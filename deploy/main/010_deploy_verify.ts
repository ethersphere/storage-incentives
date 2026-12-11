import { DeployFunction } from 'hardhat-deploy/types';
import verify, { hasExplorerKey } from '../../utils/verify';

// Verifies the mainnet contracts on every explorer with an API key (Blockscout runs gnosisscan.io),
// from their deployment records. Skipped when no explorer API key is set. The BZZ token is not deployed from this repo.
const func: DeployFunction = async function (hre) {
  if (hre.network.name !== 'mainnet' || !hasExplorerKey()) return;

  for (const name of ['PostageStamp', 'PriceOracle', 'StakeRegistry', 'Redistribution']) {
    await verify(hre, name);
    hre.deployments.log('----------------------------------------------------');
  }
};

export default func;
func.tags = ['verify'];
