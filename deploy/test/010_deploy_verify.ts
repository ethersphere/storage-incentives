import { DeployFunction } from 'hardhat-deploy/types';
import verify, { hasExplorerKey } from '../../utils/verify';

// Verifies the testnet contracts on Etherscan (API V2) from their deployment records.
// Skipped when no explorer API key is set.
const func: DeployFunction = async function (hre) {
  if (!hasExplorerKey()) return;

  for (const name of ['TestToken', 'PostageStamp', 'PriceOracle', 'StakeRegistry', 'Redistribution']) {
    await verify(hre, name);
    hre.deployments.log('----------------------------------------------------');
  }
};

export default func;
func.tags = ['verify'];
