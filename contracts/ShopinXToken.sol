// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @title ShopinX - v2
/// @notice Fixed-supply token with no owner and no admin keys.
/// The full supply is minted once to the `distributor`, which can allocate tokens (plain, with vesting,
/// or with a time lock) only during a one-time distribution phase. The phase ends permanently when the distributor
/// calls `finalizeDistribution()` or when `distributionDeadline` passes, whichever comes first.
/// After that, no address (including the distributor) has any special power over the token:
/// no mint, no freeze, no blacklist, no pause, no tax, no ownership.
contract ShopinXToken is ERC20, ERC20Burnable, ERC20Permit {

    // ─── Constants ──────────────────────────────────────────────────────────

    uint256 public constant TOTAL_SUPPLY          = 1_000_000_000e18;
    uint256 public constant PERCENT_BASE          = 100;
    uint256 public constant DISTRIBUTION_WINDOW   = 7 days;
    uint256 public constant MAX_BATCH_SIZE        = 200;   // 200 vesting grants ~15.5M gas, stays under a 16.7M per-tx cap
    uint256 public constant MAX_CLIFF_DAYS        = 1461;          // 4 years
    uint256 public constant MAX_STEP_DAYS         = 365;
    uint256 public constant MAX_SCHEDULE_DURATION = 6 * 365 days;  // cliff + all steps
    // Vesting may start in the past so that migrated holders keep their original schedule
    uint256 public constant MAX_START_IN_PAST     = 730 days;
    uint256 public constant MAX_START_IN_FUTURE   = 365 days;
    uint256 public constant MAX_LOCK_DURATION     = 4 * 365 days;  // same cap as v1

    // ─── Distribution phase ─────────────────────────────────────────────────

    address public immutable distributor;
    uint256 public immutable distributionDeadline;
    bool    public distributionFinalized;

    // ─── Vesting ────────────────────────────────────────────────────────────

    // Zero totalAmount is the sentinel for "no schedule set"
    struct VestingInfo {
        uint128 totalAmount;
        uint40  startTime;
        uint32  cliffDays;
        uint32  stepPercent;
        uint32  stepDays;
    }

    struct VestingGrant {
        address to;
        uint256 amount;
        uint256 startTime;
        uint256 cliffDays;
        uint256 stepPercent;
        uint256 stepDays;
    }

    mapping(address => VestingInfo) public vesting;

    // ─── Time lock ──────────────────────────────────────────────────────────

    // Whole amount is released at once when `until` passes. Zero amount is the sentinel for "no lock set".
    struct LockInfo {
        uint128 amount;
        uint40  until;
    }

    struct LockGrant {
        address to;
        uint256 amount;
        uint256 until;
    }

    mapping(address => LockInfo) public timeLock;

    // ─── Events ─────────────────────────────────────────────────────────────

    event Distributed(address indexed to, uint256 amount);
    event VestingCreated(
        address indexed account,
        uint256 totalAmount,
        uint256 startTime,
        uint256 cliffDays,
        uint256 stepPercent,
        uint256 stepDays
    );
    event TimeLockCreated(address indexed account, uint256 amount, uint256 until);
    event DistributionFinalized(uint256 timestamp, uint256 distributorBalance);

    // ─── Errors ─────────────────────────────────────────────────────────────

    error NotDistributor();
    error DistributionClosed();
    error InvalidAddress();
    error InvalidAmount();
    error LengthMismatch();
    error BatchTooLarge();
    error InvalidSchedule();
    error VestingAlreadyDefined(address account);
    error LockAlreadyDefined(address account);
    error InvalidLock();
    error TransferExceedsUnlocked(uint256 available, uint256 requested);
    error TransferToTokenContract();

    // ─── Constructor ────────────────────────────────────────────────────────

    /// @param distributor_ Wallet that receives the full supply and runs the one-time distribution
    ///        (hardware wallet recommended). It has no powers after the distribution phase.
    constructor(address distributor_)
        ERC20("ShopinX", "SHOPINX")
        ERC20Permit("ShopinX")
    {
        if (distributor_ == address(0)) revert InvalidAddress();
        distributor = distributor_;
        distributionDeadline = block.timestamp + DISTRIBUTION_WINDOW;
        _mint(distributor_, TOTAL_SUPPLY);
    }

    modifier onlyDuringDistribution() {
        if (msg.sender != distributor) revert NotDistributor();
        if (!isDistributionActive()) revert DistributionClosed();
        _;
    }

    function isDistributionActive() public view returns (bool) {
        return !distributionFinalized && block.timestamp <= distributionDeadline;
    }

    // ─── One-time distribution ──────────────────────────────────────────────

    /// @notice Plain transfers from the distributor (e.g. migration of unlocked balances)
    function batchTransfer(address[] calldata to, uint256[] calldata amounts)
        external
        onlyDuringDistribution
    {
        uint256 n = to.length;
        if (n != amounts.length) revert LengthMismatch();
        if (n == 0 || n > MAX_BATCH_SIZE) revert BatchTooLarge();

        for (uint256 i = 0; i < n; ++i) {
            if (to[i] == address(0)) revert InvalidAddress();
            if (amounts[i] == 0) revert InvalidAmount();
            _transfer(distributor, to[i], amounts[i]);
            emit Distributed(to[i], amounts[i]);
        }
    }

    /// @notice Transfers from the distributor with a vesting schedule attached to each recipient.
    /// Release is linear within each step (no jumps), starting after the cliff.
    function batchTransferWithVesting(VestingGrant[] calldata grants)
        external
        onlyDuringDistribution
    {
        uint256 n = grants.length;
        if (n == 0 || n > MAX_BATCH_SIZE) revert BatchTooLarge();

        for (uint256 i = 0; i < n; ++i) {
            VestingGrant calldata g = grants[i];
            if (g.to == address(0) || g.to == distributor) revert InvalidAddress();
            if (g.amount == 0 || g.amount > type(uint128).max) revert InvalidAmount();
            _validateSchedule(g.startTime, g.cliffDays, g.stepPercent, g.stepDays);
            if (vesting[g.to].totalAmount != 0) revert VestingAlreadyDefined(g.to);

            vesting[g.to] = VestingInfo({
                totalAmount: uint128(g.amount),
                startTime:   uint40(g.startTime),
                cliffDays:   uint32(g.cliffDays),
                stepPercent: uint32(g.stepPercent),
                stepDays:    uint32(g.stepDays)
            });

            _transfer(distributor, g.to, g.amount);
            emit VestingCreated(g.to, g.amount, g.startTime, g.cliffDays, g.stepPercent, g.stepDays);
        }
    }

    /// @notice Transfers from the distributor that stay fully locked until `until`, then unlock all at once
    function batchTransferWithLock(LockGrant[] calldata grants)
        external
        onlyDuringDistribution
    {
        uint256 n = grants.length;
        if (n == 0 || n > MAX_BATCH_SIZE) revert BatchTooLarge();

        for (uint256 i = 0; i < n; ++i) {
            LockGrant calldata g = grants[i];
            if (g.to == address(0) || g.to == distributor) revert InvalidAddress();
            if (g.amount == 0 || g.amount > type(uint128).max) revert InvalidAmount();
            if (g.until <= block.timestamp || g.until > block.timestamp + MAX_LOCK_DURATION) revert InvalidLock();
            if (timeLock[g.to].amount != 0) revert LockAlreadyDefined(g.to);

            timeLock[g.to] = LockInfo({amount: uint128(g.amount), until: uint40(g.until)});

            _transfer(distributor, g.to, g.amount);
            emit TimeLockCreated(g.to, g.amount, g.until);
        }
    }

    /// @notice Permanently ends the distribution phase. Irreversible.
    function finalizeDistribution() external onlyDuringDistribution {
        distributionFinalized = true;
        emit DistributionFinalized(block.timestamp, balanceOf(distributor));
    }

    function _validateSchedule(
        uint256 startTime,
        uint256 cliffDays,
        uint256 stepPercent,
        uint256 stepDays
    ) internal view {
        if (startTime + MAX_START_IN_PAST < block.timestamp) revert InvalidSchedule();
        if (startTime > block.timestamp + MAX_START_IN_FUTURE) revert InvalidSchedule();
        if (stepPercent == 0 || stepPercent > PERCENT_BASE || PERCENT_BASE % stepPercent != 0) {
            revert InvalidSchedule();
        }
        if (stepDays == 0 || stepDays > MAX_STEP_DAYS) revert InvalidSchedule();
        if (cliffDays > MAX_CLIFF_DAYS) revert InvalidSchedule();
        uint256 duration = (cliffDays + (PERCENT_BASE / stepPercent) * stepDays) * 1 days;
        if (duration > MAX_SCHEDULE_DURATION) revert InvalidSchedule();
    }

    // ─── Views ──────────────────────────────────────────────────────────────

    /// @notice Amount of the account's vesting allocation that is released so far
    function vestedAmount(address account) public view returns (uint256) {
        VestingInfo memory v = vesting[account];
        if (v.totalAmount == 0) return 0;
        if (block.timestamp <= uint256(v.startTime)) return 0;

        uint256 elapsed      = block.timestamp - uint256(v.startTime);
        uint256 cliffSeconds = uint256(v.cliffDays) * 1 days;
        if (elapsed < cliffSeconds) return 0;

        uint256 afterCliff  = elapsed - cliffSeconds;
        uint256 stepSeconds = uint256(v.stepDays) * 1 days;
        uint256 totalSteps  = PERCENT_BASE / uint256(v.stepPercent);

        uint256 completedSteps = afterCliff / stepSeconds;
        if (completedSteps >= totalSteps) return uint256(v.totalAmount);

        // Multiply before divide to minimise precision loss
        uint256 vestedFromCompleted = (uint256(v.totalAmount) * completedSteps * uint256(v.stepPercent)) / PERCENT_BASE;
        // Linear release inside the current step
        uint256 currentStepElapsed  = afterCliff % stepSeconds;
        uint256 vestedFromCurrent   = (uint256(v.totalAmount) * uint256(v.stepPercent) * currentStepElapsed) / (PERCENT_BASE * stepSeconds);

        return vestedFromCompleted + vestedFromCurrent;
    }

    /// @notice Tokens of the account that are still locked by vesting or by a time lock
    function lockedBalanceOf(address account) public view returns (uint256 locked) {
        VestingInfo memory v = vesting[account];
        if (v.totalAmount != 0) locked = uint256(v.totalAmount) - vestedAmount(account);
        LockInfo memory l = timeLock[account];
        if (l.amount != 0 && block.timestamp < uint256(l.until)) locked += uint256(l.amount);
    }

    /// @notice True while any part of the account's allocation is still locked
    function isLocked(address account) external view returns (bool) {
        return lockedBalanceOf(account) > 0;
    }

    /// @notice How many tokens the account can transfer or burn right now
    function availableToTransfer(address account) public view returns (uint256) {
        uint256 balance = balanceOf(account);
        uint256 locked  = lockedBalanceOf(account);
        return balance > locked ? balance - locked : 0;
    }

    // ─── Transfer gate ──────────────────────────────────────────────────────

    function _update(address from, address to, uint256 value) internal override(ERC20) {
        // Tokens sent to the token contract itself would be stuck forever (there is no owner to recover them)
        if (to == address(this)) revert TransferToTokenContract();
        if (from != address(0)) {
            uint256 locked = lockedBalanceOf(from);
            if (locked > 0) {
                uint256 balance = balanceOf(from);
                if (balance < value + locked) {
                    revert TransferExceedsUnlocked(balance > locked ? balance - locked : 0, value);
                }
            }
        }
        super._update(from, to, value);
    }
}
