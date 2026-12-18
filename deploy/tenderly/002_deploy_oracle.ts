import { DeployFunction } from 'hardhat-deploy/types';
import { networkConfig } from '../../helper-hardhat-config';
import { pauseIfNewlyDeployed } from '../../utils/pause';

const func: DeployFunction = async function ({ deployments, getNamedAccounts, network }) {
  const { deploy, get, log } = deployments;
  const { deployer } = await getNamedAccounts();

  const args = [(await get('PostageStamp')).address];
  const result = await deploy('PriceOracle', {
    from: deployer,
    args: args,
    log: true,
    waitConfirmations: networkConfig[network.name]?.blockConfirmations || 6,
  });

  // New contracts start paused. Unpause by hand when the switch is ready.
  await pauseIfNewlyDeployed(deployments, 'PriceOracle', result, deployer);

  log('----------------------------------------------------');
};

export default func;
func.tags = ['oracle', 'contracts'];
