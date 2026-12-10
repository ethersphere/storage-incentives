import { DeployFunction } from 'hardhat-deploy/types';
import verify from '../../utils/verify';

// Verifies the testnet contracts on Etherscan (API V2) from their deployment records.
// Skipped when ETHERSCAN_API_KEY is not set.
const func: DeployFunction = async function (hre) {
  if (!process.env.ETHERSCAN_API_KEY) return;

  for (const name of ['TestToken', 'PostageStamp', 'PriceOracle', 'StakeRegistry', 'Redistribution']) {
    await verify(hre, name);
    hre.deployments.log('----------------------------------------------------');
  }
};

export default func;
func.tags = ['verify'];
