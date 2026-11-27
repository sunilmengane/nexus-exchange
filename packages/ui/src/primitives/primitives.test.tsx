// story: P19-05 · 23 §1 · behaviour and accessibility of the shared primitives
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Alert,
  Badge,
  Button,
  Input,
  Label,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '../index';

afterEach(cleanup);

describe('Button', () => {
  it('is a real button that does not submit forms by accident', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Send</Button>);
    const button = screen.getByRole('button', { name: 'Send' });
    expect(button.getAttribute('type')).toBe('button');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('does not fire when disabled', async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Pay
      </Button>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Pay' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders its child as the element when asChild is set (links keep link semantics)', () => {
    render(
      <Button asChild>
        <a href="/send">Send money</a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Send money' });
    expect(link.getAttribute('href')).toBe('/send');
    expect(link.getAttribute('type')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Label + Input + Select', () => {
  it('associates labels with their fields', () => {
    render(
      <>
        <Label htmlFor="amount">You send</Label>
        <Input id="amount" inputMode="decimal" />
        <Label htmlFor="reason">Reason for sending</Label>
        <Select id="reason" defaultValue="family">
          <option value="family">Family support</option>
        </Select>
      </>,
    );
    expect(screen.getByLabelText('You send').tagName).toBe('INPUT');
    expect((screen.getByLabelText('Reason for sending') as HTMLSelectElement).value).toBe('family');
  });
});

describe('Badge and Alert', () => {
  it('applies the tone tokens, never raw colours', () => {
    render(<Badge tone="danger">Needs you</Badge>);
    expect(screen.getByText('Needs you').className).toContain('bg-tone-danger-bg');
  });

  it('announces alerts to assistive technology', () => {
    render(<Alert tone="danger">Your money is safe</Alert>);
    expect(screen.getByRole('status').textContent).toBe('Your money is safe');
  });
});

describe('Table', () => {
  it('marks header cells as column headers and right-aligns numbers', () => {
    render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Recipient</TableHead>
            <TableHead numeric>You sent</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>Ngozi</TableCell>
            <TableCell numeric>£300.00</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getAllByRole('columnheader')).toHaveLength(2);
    expect(screen.getByText('£300.00').className).toContain('tabular-nums');
  });
});

describe('cn', () => {
  it('lets later Tailwind classes win', () => {
    expect(cn('px-3 text-sm', 'px-5')).toBe('text-sm px-5');
  });
});
