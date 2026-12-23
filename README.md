# ShopinX (SHOPINX) — BEP-20 Token on BNB Chain

Official Solidity source code of the **ShopinX (SHOPINX)** utility token, deployed on
**BNB Smart Chain (BSC)**, the EVM chain of the **BNB Chain** ecosystem.

| | |
|---|---|
| Network | BNB Smart Chain (BSC) — chain ID 56 |
| Standard | BEP-20 (ERC-20 compatible) |
| Contract | [`0x4f0ED1f48BEaa4797a62202A21804CaDc2170D6B`](https://bscscan.com/address/0x4f0ED1f48BEaa4797a62202A21804CaDc2170D6B#code) |
| Verified source | [BscScan](https://bscscan.com/address/0x4f0ED1f48BEaa4797a62202A21804CaDc2170D6B#code) (identical to [`contracts/ShopinXToken.sol`](contracts/ShopinXToken.sol)) |
| Name / Symbol / Decimals | ShopinX / SHOPINX / 18 |
| Total supply | 1,000,000,000 SHOPINX (fixed) |
| Security audit | [CertiK Skynet](https://skynet.certik.com/projects/shopinx-shopinx-io) |
| Deployment tx | [`0xae2c09fc…69c37a9`](https://bscscan.com/tx/0xae2c09fc8075efdbd66ddc33b53997a6d344c547326354ec88f33352f69c37a9) (block 129,140,772) |

## Key properties

- **Fixed supply.** The full 1B supply is minted once in the constructor. There is no mint function.
- **No owner and no admin keys.** No pause, no blacklist, no freeze, no transfer tax, no fee switch.
- **One-time distribution phase.** The `distributor` could allocate tokens (plain, with vesting, or with
  a time lock) only until `distributionDeadline` (29 Oct 2026, 13:49 UTC). That phase has ended permanently.
  Nobody, including the distributor, has any special power over the token anymore.
- **On-chain vesting and time locks.** Locked allocations are enforced by the contract itself. A transfer that
  exceeds the unlocked balance reverts.
- **Burnable and EIP-2612 permit**, built on OpenZeppelin Contracts 5.5.0.

### Useful read functions

| Function | Returns |
|---|---|
| `availableToTransfer(address)` | Tokens the account can transfer right now |
| `lockedBalanceOf(address)` | Tokens still locked by vesting or a time lock |
| `vestedAmount(address)` | Tokens already released from the account's vesting schedule |
| `isLocked(address)` | `true` while any part of the account's allocation is locked |
| `isDistributionActive()` | `false`: the distribution phase is over |

## Build and test

```bash
npm install
npx hardhat compile
npx hardhat test
```

Compiler: solc `0.8.27`, optimizer enabled (200 runs), EVM version `cancun`. These are the same settings as the
verified BSC deployment.

## Migration from the v1 contract

SHOPINX (v2) replaces the earlier SPX contract `0xCa56094722450016F280C4Fd6a333E5c36903827`.
Holders were migrated 1:1 on BNB Chain in October 2026. The v1 contract is **deprecated**. Please use only
the v2 address above.

## Links

- Website: [shopinx.io](https://shopinx.io)
- Whitepaper: [ShopinX Whitepaper v2.2](https://shopinx.io/ShopinX_Whitepaper_v2.2.pdf)
- X (Twitter): [@ShopinxSPX](https://x.com/ShopinxSPX)
- Telegram: [t.me/shopinxchat](https://t.me/shopinxchat)


## Development

Smart contract development: [Muhammet Gök](https://github.com/muhammetgk)

## License

[MIT](LICENSE)
