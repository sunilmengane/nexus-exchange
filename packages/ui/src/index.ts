// story: P19-05 · Web design system (23 §1): shadcn/ui primitives in the mockup style. Composite
// components (MoneyInput, QuoteBreakdown, StatusChip, AppShell, …) build on these.
export { cn } from './lib/cn';
export { Button, buttonVariants, type ButtonProps } from './primitives/button';
export { Badge, badgeVariants, type BadgeTone } from './primitives/badge';
export { Card, CardAction, CardDescription, CardHeader, CardTitle } from './primitives/card';
export { FieldError, FieldHint, Input, Label, Select } from './primitives/form';
export { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './primitives/table';
export { Alert, Avatar, AvatarFallback, Separator, Skeleton } from './primitives/feedback';
export {
  IconTile,
  InitialsAvatar,
  ListRow,
  PageHeader,
  StatCard,
  StatusChip,
  type Tone,
  type Trend,
} from './composites/layout';
export {
  EmptyState,
  ErrorState,
  ForbiddenState,
  LoadingRows,
  StaleBanner,
} from './composites/states';
export {
  MoneyText,
  QuoteBreakdown,
  RateDisplay,
  type BreakdownRow,
  type MoneyProps,
} from './composites/money';
export { MoneyInput, type MoneyInputProps } from './composites/money-input';
export {
  CountdownTimer,
  formatRemaining,
  type CountdownTimerProps,
} from './composites/countdown-timer';
export { SidePanel, type SidePanelProps } from './composites/side-panel';
export { AlertModal, type AlertModalProps } from './composites/alert-modal';
export {
  AppShell,
  type AppShellLabels,
  type AppShellProps,
  type LinkProps,
  type NavItem,
  type NavSection,
} from './shell/app-shell';
export { AccountChip, NotificationsLink, TopbarActions, TopbarSpacer } from './shell/topbar';
