import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";

const E = (n: string | number) => ethers.parseUnits(n.toString(), 18);
const DAY = 24 * 60 * 60;

async function deploy() {
  const [distributor, alice, bob, carol, team, marketing, reserve] = await ethers.getSigners();
  const Factory = await ethers.getContractFactory("ShopinXToken");
  const token = await Factory.deploy(distributor.address);
  await token.waitForDeployment();
  return { token, distributor, alice, bob, carol, team, marketing, reserve };
}

function grant(to: string, amount: bigint, startTime: number, cliffDays: number, stepPercent: number, stepDays: number) {
  return { to, amount, startTime, cliffDays, stepPercent, stepDays };
}

function lock(to: string, amount: bigint, until: number) {
  return { to, amount, until };
}

describe("ShopinXToken v2", function () {
  it("mints the fixed 1B supply to the distributor and has no owner", async function () {
    const { token, distributor } = await deploy();
    expect(await token.name()).to.equal("ShopinX");
    expect(await token.symbol()).to.equal("SHOPINX");
    expect(await token.decimals()).to.equal(18n);
    expect(await token.totalSupply()).to.equal(E(1_000_000_000));
    expect(await token.balanceOf(distributor.address)).to.equal(E(1_000_000_000));
    expect(await token.distributor()).to.equal(distributor.address);
    expect(await token.isDistributionActive()).to.equal(true);
    for (const fn of ["owner", "mint", "setLock", "removeLock", "transferWithLock", "transferWithVesting", "renounceOwnership", "transferOwnership", "pause"]) {
      expect((token.interface as any).getFunction(fn)).to.equal(null, `${fn} must not exist`);
    }
  });

  it("allocates team / marketing / reserve with the same amounts and schedules as v1 (25% circulating stays with the distributor)", async function () {
    const { token, distributor, team, marketing, reserve } = await deploy();
    const now = await time.latest();
    await token.batchTransferWithVesting([
      grant(reserve.address,   E(500_000_000), now, 360, 20, 126), // 50%
      grant(marketing.address, E(200_000_000), now, 180, 20, 36),  // 20%
      grant(team.address,      E(50_000_000),  now, 360, 5, 27),   // 5%
    ]);
    expect(await token.balanceOf(distributor.address)).to.equal(E(250_000_000)); // 25% circulating
    expect(await token.availableToTransfer(reserve.address)).to.equal(0n);
    expect(await token.availableToTransfer(marketing.address)).to.equal(0n);
    expect(await token.availableToTransfer(team.address)).to.equal(0n);
    expect(await token.isLocked(team.address)).to.equal(true);

    // Marketing: cliff 180 days, then 5 steps of 36 days → fully released after 360 days
    await time.increaseTo(now + 180 * DAY + 36 * DAY);
    expect(await token.vestedAmount(marketing.address)).to.be.closeTo(E(40_000_000), E(1));
    await time.increaseTo(now + 360 * DAY + 1);
    expect(await token.vestedAmount(marketing.address)).to.equal(E(200_000_000));
    expect(await token.isLocked(marketing.address)).to.equal(false);

    // Team: cliff 360 days, then 20 steps of 27 days → fully released after 900 days
    await time.increaseTo(now + 900 * DAY + 1);
    expect(await token.vestedAmount(team.address)).to.equal(E(50_000_000));
    // Reserve: cliff 360 days, then 5 steps of 126 days → fully released after 990 days
    expect(await token.isLocked(reserve.address)).to.equal(true);
    await time.increaseTo(now + 990 * DAY + 1);
    expect(await token.vestedAmount(reserve.address)).to.equal(E(500_000_000));
  });

  it("supports the longer daily-linear treasury schedule (start 23.07.2026, same first unlock dates)", async function () {
    const { token, team, marketing, reserve } = await deploy();
    // Earlier tests move the chain clock forward, so place the start 91 days back (23.07 -> 22.10.2026)
    const start = (await time.latest()) - 91 * DAY;
    await token.batchTransferWithVesting([
      grant(reserve.address,   E(500_000_000), start, 360, 1, 15), // 18.07.2027 + ~49 months
      grant(marketing.address, E(200_000_000), start, 180, 1, 7),  // 19.01.2027 + ~23 months
      grant(team.address,      E(50_000_000),  start, 360, 1, 11), // 18.07.2027 + ~36 months
    ]);
    // Nothing before the original first unlock dates
    await time.increaseTo(start + 180 * DAY);
    expect(await token.vestedAmount(marketing.address)).to.equal(0n);
    // Marketing: half after 350 days of release, fully released after 700 days
    await time.increaseTo(start + (180 + 350) * DAY);
    expect(await token.vestedAmount(marketing.address)).to.be.closeTo(E(100_000_000), E(1));
    await time.increaseTo(start + (180 + 700) * DAY);
    expect(await token.vestedAmount(marketing.address)).to.equal(E(200_000_000));
    // Team fully released after 360 + 1100 days, reserve after 360 + 1500 days
    await time.increaseTo(start + (360 + 1100) * DAY);
    expect(await token.vestedAmount(team.address)).to.equal(E(50_000_000));
    expect(await token.isLocked(reserve.address)).to.equal(true);
    await time.increaseTo(start + (360 + 1500) * DAY);
    expect(await token.vestedAmount(reserve.address)).to.equal(E(500_000_000));
  });

  it("lets migrated holders keep their original schedule (start in the past)", async function () {
    const { token, alice } = await deploy();
    const now = await time.latest();
    const start = now - 90 * DAY; // original vesting started 90 days ago
    await token.batchTransferWithVesting([grant(alice.address, E(1000), start, 30, 10, 7)]);
    // 90 days elapsed: 60 days after cliff = 8 full steps (80%) + 4/7 of a step (~5.71%)
    const vested = await token.vestedAmount(alice.address);
    expect(vested).to.be.closeTo(E("857.142857"), E("0.01"));
    expect(await token.availableToTransfer(alice.address)).to.equal(vested);
  });

  it("returns zero vested before a future start time", async function () {
    const { token, alice } = await deploy();
    const now = await time.latest();
    await token.batchTransferWithVesting([grant(alice.address, E(1000), now + 10 * DAY, 0, 50, 10)]);
    expect(await token.vestedAmount(alice.address)).to.equal(0n);
    await time.increaseTo(now + 15 * DAY);
    expect(await token.vestedAmount(alice.address)).to.be.closeTo(E(250), E("0.01"));
  });

  it("blocks transfers and burns of locked tokens but allows unlocked ones", async function () {
    const { token, distributor, alice, bob } = await deploy();
    const now = await time.latest();
    await token.batchTransferWithVesting([grant(alice.address, E(1000), now, 10, 100, 10)]);
    await expect(token.connect(alice).transfer(bob.address, E(1))).to.be.revertedWithCustomError(token, "TransferExceedsUnlocked");
    await expect(token.connect(alice).burn(E(1))).to.be.revertedWithCustomError(token, "TransferExceedsUnlocked");

    // Extra tokens received later are freely transferable and do not extend the lock
    await token.batchTransfer([alice.address], [E(50)]);
    await token.connect(alice).transfer(bob.address, E(50));
    expect(await token.balanceOf(bob.address)).to.equal(E(50));
    await expect(token.connect(alice).transfer(bob.address, 1n)).to.be.revertedWithCustomError(token, "TransferExceedsUnlocked");

    // Fully released after cliff (10d) + one 100% step (10d)
    await time.increaseTo(now + 20 * DAY + 1);
    await token.connect(alice).transfer(bob.address, E(1000));
    expect(await token.balanceOf(bob.address)).to.equal(E(1050));
    expect(await token.balanceOf(distributor.address)).to.equal(E(1_000_000_000) - E(1050));
  });

  it("only the distributor can distribute", async function () {
    const { token, alice, bob } = await deploy();
    const now = await time.latest();
    await expect(token.connect(alice).batchTransfer([bob.address], [E(1)])).to.be.revertedWithCustomError(token, "NotDistributor");
    await expect(token.connect(alice).batchTransferWithVesting([grant(bob.address, E(1), now, 0, 100, 1)])).to.be.revertedWithCustomError(token, "NotDistributor");
    await expect(token.connect(alice).finalizeDistribution()).to.be.revertedWithCustomError(token, "NotDistributor");
  });

  it("finalizeDistribution permanently disables all distribution functions", async function () {
    const { token, alice } = await deploy();
    const now = await time.latest();
    await expect(token.finalizeDistribution()).to.emit(token, "DistributionFinalized");
    expect(await token.isDistributionActive()).to.equal(false);
    await expect(token.batchTransfer([alice.address], [E(1)])).to.be.revertedWithCustomError(token, "DistributionClosed");
    await expect(token.batchTransferWithVesting([grant(alice.address, E(1), now, 0, 100, 1)])).to.be.revertedWithCustomError(token, "DistributionClosed");
    await expect(token.finalizeDistribution()).to.be.revertedWithCustomError(token, "DistributionClosed");
    // Normal ERC20 transfers keep working for everyone, including the distributor
    await token.transfer(alice.address, E(1));
    expect(await token.balanceOf(alice.address)).to.equal(E(1));
  });

  it("distribution closes automatically after the 7-day window", async function () {
    const { token, alice } = await deploy();
    const deadline = await token.distributionDeadline();
    expect(deadline - BigInt(await time.latest())).to.equal(BigInt(7 * DAY));
    await time.increaseTo(deadline);
    expect(await token.isDistributionActive()).to.equal(true);
    await time.increaseTo(deadline + 1n);
    expect(await token.isDistributionActive()).to.equal(false);
    await expect(token.batchTransfer([alice.address], [E(1)])).to.be.revertedWithCustomError(token, "DistributionClosed");
  });

  it("rejects invalid schedules, duplicates and bad input", async function () {
    const { token, distributor, alice } = await deploy();
    const now = await time.latest();
    const bad = [
      grant(alice.address, E(1), now, 0, 3, 10),                 // 100 not divisible by 3
      grant(alice.address, E(1), now, 0, 0, 10),                 // zero step percent
      grant(alice.address, E(1), now, 0, 10, 0),                 // zero step days
      grant(alice.address, E(1), now, 0, 10, 366),               // step too long
      grant(alice.address, E(1), now, 1462, 100, 1),             // cliff too long
      grant(alice.address, E(1), now, 1000, 1, 20),              // total duration > 6 years
      grant(alice.address, E(1), now - 731 * DAY, 0, 100, 1),    // start too far in the past
      grant(alice.address, E(1), now + 366 * DAY, 0, 100, 1),    // start too far in the future
    ];
    for (const g of bad) {
      await expect(token.batchTransferWithVesting([g])).to.be.revertedWithCustomError(token, "InvalidSchedule");
    }
    await expect(token.batchTransferWithVesting([grant(alice.address, 0n, now, 0, 100, 1)])).to.be.revertedWithCustomError(token, "InvalidAmount");
    await expect(token.batchTransferWithVesting([grant(distributor.address, E(1), now, 0, 100, 1)])).to.be.revertedWithCustomError(token, "InvalidAddress");
    await expect(token.batchTransferWithVesting([grant(ethers.ZeroAddress, E(1), now, 0, 100, 1)])).to.be.revertedWithCustomError(token, "InvalidAddress");
    await token.batchTransferWithVesting([grant(alice.address, E(1), now, 0, 100, 1)]);
    await expect(token.batchTransferWithVesting([grant(alice.address, E(1), now, 0, 100, 1)])).to.be.revertedWithCustomError(token, "VestingAlreadyDefined");
    await expect(token.batchTransfer([alice.address], [E(1), E(2)])).to.be.revertedWithCustomError(token, "LengthMismatch");
    await expect(token.batchTransfer([], [])).to.be.revertedWithCustomError(token, "BatchTooLarge");
    await expect(token.batchTransfer([ethers.ZeroAddress], [E(1)])).to.be.revertedWithCustomError(token, "InvalidAddress");
    await expect(token.batchTransfer([alice.address], [0n])).to.be.revertedWithCustomError(token, "InvalidAmount");
  });

  it("handles a full batch of 200 transfers and 200 vesting grants", async function () {
    const { token } = await deploy();
    const now = await time.latest();
    const addrs = Array.from({ length: 200 }, () => ethers.Wallet.createRandom().address);
    const tx1 = await token.batchTransfer(addrs, addrs.map(() => E(100)));
    const r1 = await tx1.wait();
    const addrs2 = Array.from({ length: 200 }, () => ethers.Wallet.createRandom().address);
    const tx2 = await token.batchTransferWithVesting(addrs2.map((a) => grant(a, E(100), now, 30, 10, 7)));
    const r2 = await tx2.wait();
    console.log(`      gas: 200 transfers = ${r1!.gasUsed}, 200 vesting grants = ${r2!.gasUsed}`);
    const tooMany = Array.from({ length: 201 }, () => ethers.Wallet.createRandom().address);
    await expect(token.batchTransfer(tooMany, tooMany.map(() => E(1)))).to.be.revertedWithCustomError(token, "BatchTooLarge");
  });

  it("time lock keeps the whole amount locked and releases it all at once", async function () {
    const { token, alice, bob } = await deploy();
    const now = await time.latest();
    const until = now + 7 * DAY;
    await expect(token.batchTransferWithLock([lock(alice.address, E(1000), until)]))
      .to.emit(token, "TimeLockCreated").withArgs(alice.address, E(1000), until);
    expect(await token.isLocked(alice.address)).to.equal(true);
    expect(await token.availableToTransfer(alice.address)).to.equal(0n);
    await expect(token.connect(alice).transfer(bob.address, 1n)).to.be.revertedWithCustomError(token, "TransferExceedsUnlocked");

    await time.increaseTo(until - 60);
    expect(await token.availableToTransfer(alice.address)).to.equal(0n);
    await time.increaseTo(until);
    expect(await token.availableToTransfer(alice.address)).to.equal(E(1000));
    expect(await token.isLocked(alice.address)).to.equal(false);
    await token.connect(alice).transfer(bob.address, E(1000));
    expect(await token.balanceOf(bob.address)).to.equal(E(1000));
  });

  it("an account can hold a vesting grant and a time lock together", async function () {
    const { token, alice, bob } = await deploy();
    const now = await time.latest();
    await token.batchTransferWithVesting([grant(alice.address, E(1000), now, 30, 100, 10)]);
    await token.batchTransferWithLock([lock(alice.address, E(500), now + 7 * DAY)]);
    expect(await token.lockedBalanceOf(alice.address)).to.equal(E(1500));
    await time.increaseTo(now + 7 * DAY);
    expect(await token.lockedBalanceOf(alice.address)).to.equal(E(1000));
    await token.connect(alice).transfer(bob.address, E(500));
    await expect(token.connect(alice).transfer(bob.address, 1n)).to.be.revertedWithCustomError(token, "TransferExceedsUnlocked");
  });

  it("rejects invalid time locks and closes with the distribution phase", async function () {
    const { token, distributor, alice } = await deploy();
    const now = await time.latest();
    await expect(token.batchTransferWithLock([lock(alice.address, E(1), now)])).to.be.revertedWithCustomError(token, "InvalidLock");
    await expect(token.batchTransferWithLock([lock(alice.address, E(1), now + 4 * 365 * DAY + 60)])).to.be.revertedWithCustomError(token, "InvalidLock");
    await expect(token.batchTransferWithLock([lock(alice.address, 0n, now + DAY)])).to.be.revertedWithCustomError(token, "InvalidAmount");
    await expect(token.batchTransferWithLock([lock(distributor.address, E(1), now + DAY)])).to.be.revertedWithCustomError(token, "InvalidAddress");
    await expect(token.connect(alice).batchTransferWithLock([lock(alice.address, E(1), now + DAY)])).to.be.revertedWithCustomError(token, "NotDistributor");
    await token.batchTransferWithLock([lock(alice.address, E(1), now + DAY)]);
    await expect(token.batchTransferWithLock([lock(alice.address, E(1), now + DAY)])).to.be.revertedWithCustomError(token, "LockAlreadyDefined");
    await token.finalizeDistribution();
    await expect(token.batchTransferWithLock([lock(alice.address, E(1), now + DAY)])).to.be.revertedWithCustomError(token, "DistributionClosed");
  });

  it("handles a full batch of 200 time locks", async function () {
    const { token } = await deploy();
    const until = (await time.latest()) + 7 * DAY;
    const addrs = Array.from({ length: 200 }, () => ethers.Wallet.createRandom().address);
    const r = await (await token.batchTransferWithLock(addrs.map((a) => lock(a, E(100), until)))).wait();
    console.log(`      gas: 200 time locks = ${r!.gasUsed}`);
  });

  it("rejects transfers to the token contract itself", async function () {
    const { token, alice, bob } = await deploy();
    const self = await token.getAddress();
    await expect(token.transfer(self, E(1))).to.be.revertedWithCustomError(token, "TransferToTokenContract");
    await expect(token.batchTransfer([self], [E(1)])).to.be.revertedWithCustomError(token, "TransferToTokenContract");
    await token.transfer(alice.address, E(10));
    await token.connect(alice).approve(bob.address, E(10));
    await expect(token.connect(bob).transferFrom(alice.address, self, E(1))).to.be.revertedWithCustomError(token, "TransferToTokenContract");
    // Ordinary transfers, including to other contracts, keep working
    await token.connect(alice).transfer(bob.address, E(1));
    expect(await token.balanceOf(bob.address)).to.equal(E(1));
  });

  it("supports EIP-2612 permit", async function () {
    const { token, distributor, alice } = await deploy();
    const deadline = (await time.latest()) + 3600;
    const domain = { name: "ShopinX", version: "1", chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await token.getAddress() };
    const types = { Permit: [
      { name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" } ] };
    const value = E(5);
    const sig = ethers.Signature.from(await distributor.signTypedData(domain, types, { owner: distributor.address, spender: alice.address, value, nonce: 0n, deadline }));
    await token.permit(distributor.address, alice.address, value, deadline, sig.v, sig.r, sig.s);
    expect(await token.allowance(distributor.address, alice.address)).to.equal(value);
  });
});
