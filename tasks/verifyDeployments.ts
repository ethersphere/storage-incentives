/**
 * Verify Deployments Task - verify hardhat-deploy deployments on Etherscan (API V2) and Blockscout
 *
 * Usage:
 *   npx hardhat verify-deployments --network testnet
 *   npx hardhat verify-deployments --network mainnet --contracts Redistribution,PriceOracle
 *
 * Verifies on every explorer that has a key in .env: ETHERSCAN_API_KEY (one Etherscan.io key for
 * every chain) and BLOCKSCOUT_API_KEY (one Blockscout PRO API key for every chain, from
 * dev.blockscout.com). Mainnet (Gnosis) uses Blockscout (gnosisscan.io).
 * Already fully verified contracts are skipped.
 */

import { task } from 'hardhat/config';
import verify from '../utils/verify';

task('verify-deployments', 'Verify the deployments of the selected network on Etherscan (API V2) and Blockscout')
  .addOptionalParam('contracts', 'Comma separated deployment names (default: all deployments of the network)')
  .setAction(async ({ contracts }: { contracts?: string }, hre) => {
    const names = contracts
      ? contracts
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean)
      : Object.keys(await hre.deployments.all());

    let failed = 0;
    for (const name of names) {
      if (!(await verify(hre, name))) failed++;
    }
    if (failed > 0) {
      throw new Error(`${failed} of ${names.length} contracts are not verified`);
    }
  });
