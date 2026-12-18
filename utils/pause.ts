import { DeploymentsExtension, DeployResult } from 'hardhat-deploy/types';

// A newly deployed contract starts paused, so that it cannot run next to the
// contract it replaces. An admin unpauses it by hand when the switch is ready
// (on mainnet: the multisig, with unPause()).
//
// Only a new deployment is paused. A deployment that hardhat-deploy reuses
// (same bytecode and arguments) is left as it is.
export async function pauseIfNewlyDeployed(
  deployments: DeploymentsExtension,
  name: string,
  result: DeployResult,
  from: string
): Promise<void> {
  const { execute, log } = deployments;

  if (!result.newlyDeployed) {
    return;
  }

  if (await isPaused(deployments, name)) {
    log(`${name} is already paused`);
    return;
  }

  await execute(name, { from, log: true }, 'pause');

  if (!(await isPaused(deployments, name))) {
    throw new Error(`${name} at ${result.address} is not paused after pause()`);
  }

  log(`${name} at ${result.address} is PAUSED. Unpause it by hand with unPause() when the switch is ready.`);
}

// PriceOracle has `isPaused`, the other contracts use OpenZeppelin's `paused()`.
async function isPaused(deployments: DeploymentsExtension, name: string): Promise<boolean> {
  const { read, getArtifact } = deployments;
  const { abi } = await getArtifact(name);
  const getter = ['paused', 'isPaused'].find((fn) =>
    abi.some((item: { type: string; name?: string }) => item.type === 'function' && item.name === fn)
  );
  if (!getter) {
    throw new Error(`${name} has no paused() or isPaused() getter`);
  }
  return Boolean(await read(name, getter));
}
