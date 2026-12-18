import { DeployFunction } from 'hardhat-deploy/types';
import { networkConfig } from '../../helper-hardhat-config';
import { pauseIfNewlyDeployed } from '../../utils/pause';

const func: DeployFunction = async function ({ deployments, getNamedAccounts, network }) {
  const { deploy, log, get } = deployments;
  const { deployer } = await getNamedAccounts();
  const swarmNetworkID = networkConfig[network.name]?.swarmNetworkId;
  const token = await get('TestToken');
  const oracleAddress = (await get('PriceOracle')).address;

  const args = [token.address, swarmNetworkID, oracleAddress];
  const result = await deploy('StakeRegistry', {
    from: deployer,
    args: args,
    log: true,
    waitConfirmations: networkConfig[network.name]?.blockConfirmations || 6,
  });

  // New contracts start paused. Unpause by hand when the switch is ready.
  await pauseIfNewlyDeployed(deployments, 'StakeRegistry', result, deployer);

  log('----------------------------------------------------');
};

export default func;
func.tags = ['staking', 'contracts'];
