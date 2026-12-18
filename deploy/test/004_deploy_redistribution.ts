import { DeployFunction } from 'hardhat-deploy/types';
import { networkConfig } from '../../helper-hardhat-config';
import { pauseIfNewlyDeployed } from '../../utils/pause';

const func: DeployFunction = async function ({ deployments, getNamedAccounts, network }) {
  const { deploy, get, log } = deployments;
  const { deployer } = await getNamedAccounts();

  const args = [
    (await get('StakeRegistry')).address,
    (await get('PostageStamp')).address,
    (await get('PriceOracle')).address,
  ];

  const result = await deploy('Redistribution', {
    from: deployer,
    args: args,
    log: true,
    waitConfirmations: networkConfig[network.name]?.blockConfirmations || 6,
  });

  // New contracts start paused. Unpause by hand when the switch is ready.
  await pauseIfNewlyDeployed(deployments, 'Redistribution', result, deployer);

  log('----------------------------------------------------');
};

export default func;
func.tags = ['redistribution', 'contracts'];
