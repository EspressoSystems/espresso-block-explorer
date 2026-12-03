import { RainbowKitProvider } from '@rainbow-me/rainbowkit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { default as React } from 'react';
import { custom, defineChain, type Address } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { createConfig, useConnection, WagmiProvider } from 'wagmi';
import { connect } from 'wagmi/actions';
import { mock } from 'wagmi/connectors';
import {
  RainbowKitAccountAddressContext,
  RainbowKitModalContext,
} from '../../contexts/contexts';
import { RainbowKitContextInjector } from '../provider';

const account: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

// The mock connector answers account and chain requests itself. Any other
// request goes to a transport that rejects or to an unreachable local URL.
const testChain = defineChain({
  id: 31337,
  name: 'Test',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:1'] } },
});

/**
 * ConnectionProbe shows wagmi's connection status and the account address the
 * app reads from RainbowKitContextInjector, with a button that opens the
 * connect modal.
 */
const ConnectionProbe: React.FC = () => {
  const { status } = useConnection();
  const address = React.useContext(RainbowKitAccountAddressContext);
  const { openConnectModal } = React.useContext(RainbowKitModalContext);
  return (
    <>
      <output data-testid="status">{status}</output>
      <output data-testid="address">{address ?? 'none'}</output>
      <button onClick={openConnectModal}>Open connect modal</button>
    </>
  );
};

describe('RainbowKitContextInjector', () => {
  it('recovers when a wallet rejects the authorization check on page load', async () => {
    // Hydrates like the staking app: `ssr: true` and wagmi's default
    // localStorage storage, with WagmiProvider reconnecting on mount.
    const config = createConfig({
      chains: [testChain],
      connectors: [
        mock({ accounts: [account], features: { reconnect: true } }),
      ],
      ssr: true,
      transports: {
        [testChain.id]: custom({
          request: async () => {
            throw new Error('No network in tests');
          },
        }),
      },
    });
    const [connector] = config.connectors;
    const isAuthorized = vi
      .spyOn(connector, 'isAuthorized')
      .mockRejectedValue(new Error('Stale wallet session'));

    render(
      <WagmiProvider config={config}>
        <QueryClientProvider client={new QueryClient()}>
          <RainbowKitProvider>
            <RainbowKitContextInjector>
              <ConnectionProbe />
            </RainbowKitContextInjector>
          </RainbowKitProvider>
        </QueryClientProvider>
      </WagmiProvider>,
    );

    await waitFor(() => expect(isAuthorized).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent(/^disconnected$/),
    );
    expect(screen.getByTestId('address')).toHaveTextContent(/^none$/);

    fireEvent.click(screen.getByText('Open connect modal'));
    expect(await screen.findByText('Connect a Wallet')).toBeInTheDocument();

    // Connecting works and shows the account.
    await act(async () => {
      await connect(config, { connector });
    });
    await waitFor(() =>
      expect(screen.getByTestId('address')).toHaveTextContent(account),
    );
    expect(screen.getByTestId('status')).toHaveTextContent(/^connected$/);
  });
});
