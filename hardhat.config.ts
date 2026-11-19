import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

// Compiler settings used for the verified BNB Smart Chain deployment
// (solc 0.8.27, optimizer on with 200 runs, EVM version "cancun").
const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.27",
    settings: {
      evmVersion: "cancun",
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    bsc: { url: "https://bsc-dataseed.binance.org/", chainId: 56 },
    bscTestnet: { url: "https://bsc-testnet.bnbchain.org", chainId: 97 },
  },
};

export default config;
