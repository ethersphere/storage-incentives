import { DeployFunction } from 'hardhat-deploy/types';
import { networkConfig } from '../../helper-hardhat-config';
import { pauseIfNewlyDeployed } from '../../utils/pause';

const func: DeployFunction = async function ({ deployments, getNamedAccounts, network }) {
  const { deploy, log, get } = deployments;
  const { deployer } = await getNamedAccounts();

  const token = await get('TestToken');
  const argsStamp = [token.address, 16];

  const result = await deploy('PostageStamp', {
    from: deployer,
    args: argsStamp,
    log: true,
    waitConfirmations: networkConfig[network.name]?.blockConfirmations || 6,
  });

  // New contracts start paused. Unpause by hand when the switch is ready.
  await pauseIfNewlyDeployed(deployments, 'PostageStamp', result, deployer);

  log('----------------------------------------------------');
};

export default func;
func.tags = ['postageStamp', 'contracts'];
