import { DeployFunction } from 'hardhat-deploy/types';
import verify from '../../utils/verify';

// Verifies the mainnet contracts on Gnosisscan through Etherscan API V2, from their deployment
// records. Skipped when ETHERSCAN_API_KEY is not set. The BZZ token is not deployed from this repo.
const func: DeployFunction = async function (hre) {
  if (hre.network.name !== 'mainnet' || !process.env.ETHERSCAN_API_KEY) return;

  for (const name of ['PostageStamp', 'PriceOracle', 'StakeRegistry', 'Redistribution']) {
    await verify(hre, name);
    hre.deployments.log('----------------------------------------------------');
  }
};

export default func;
func.tags = ['verify'];
