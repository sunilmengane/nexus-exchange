// story: P7-01 · The wallet module (08 §4: wallet.*): what routes and other modules may use.
export {
  findWallet,
  listWallets,
  openWallet,
  type OpenedWallet,
  type WalletBalance,
  type WalletStatus,
} from './wallets';
// C9-05, C12-01: activity and monthly statements from the ledger.
export {
  walletActivity,
  walletStatement,
  type WalletMovement,
  type WalletStatement,
} from './activity';
// C9-02, C9-08: wallet transactions (07 §12), caps and top-ups.
export {
  insertWalletTx,
  lockWalletTx,
  moveWalletTx,
  type NewWalletTx,
  type WalletTx,
  type WalletTxPatch,
} from './wallet-tx';
export { walletLimits, withdrawableBalance, type WalletHandle, type WalletLimits } from './limits';
export {
  onTopUpPaymentEvent,
  startTopUp,
  type StartedTopUp,
  type TopUpDeps,
  type TopUpPaymentEvent,
  type TopUpRequest,
} from './top-up';
// C9-07: paying a transfer from the wallet.
export { payFromWallet, type WalletPayResult, type WalletPaySummary } from './pay-from-wallet';
