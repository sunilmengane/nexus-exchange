'use client';
// story: T4-01 · screens /t/{slug}/compliance/kyc, /admin/compliance/kyc · rules 12, 14 · WCAG 2.2 AA
// The decision form for one applicant, drawn from the API's `actions` array: a decision the API does
// not offer is not here. Approve needs a tier, reject an internal reason code, a request for
// information a template; every decision needs a rationale. None of it reaches the customer (rule 12).
// The first line's decisions are 🔐: the first try is answered with an emailed code, entered here,
// and the decision is repeated once with the step-up token.
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, FieldHint, Input, Label, Select } from '@nexus/ui';
import { StepUpForm, type StepUpResult } from '@nexus/web-auth/step-up';
import { startTransition, useActionState, useEffect, useId, useState } from 'react';

export type KycDecisionName = 'APPROVE' | 'REQUEST_INFO' | 'REJECT' | 'ESCALATE';

export interface KycDecisionState {
  error: 'input' | 'notAllowed' | 'notAvailable' | 'generic' | 'stepUp' | null;
  challengeId?: string;
  done?: boolean;
}
export type KycDecisionAction = (
  state: KycDecisionState,
  form: FormData,
) => Promise<KycDecisionState>;
export type KycVerify = (challengeId: string, code: string) => Promise<StepUpResult>;

const LABEL: Record<KycDecisionName, MessageKey> = {
  APPROVE: 'console.kyc.decision.APPROVE',
  REQUEST_INFO: 'console.kyc.decision.REQUEST_INFO',
  REJECT: 'console.kyc.decision.REJECT',
  ESCALATE: 'console.kyc.decision.ESCALATE',
};

export function KycDecisionForm({
  applicantId,
  actions: offered,
  tiers,
  reasons,
  templates,
  action,
  verifyCode,
}: {
  applicantId: string;
  actions: readonly KycDecisionName[];
  /** The tiers this reviewer may give (tier 3 is the MLRO's only). */
  tiers: readonly string[];
  reasons: readonly string[];
  templates: readonly string[];
  action: KycDecisionAction;
  verifyCode?: KycVerify | undefined;
}) {
  // C3-04: a request for more needs something to ask for; an item listing none offers none.
  const actions = templates.length > 0 ? offered : offered.filter((a) => a !== 'REQUEST_INFO');
  const id = useId();
  const [state, submit, pending] = useActionState(action, { error: null });
  // Controlled, so a failed attempt does not wipe what was chosen (forms reset after an action).
  const [rationale, setRationale] = useState('');
  const [tier, setTier] = useState(tiers[0] ?? '');
  const [reasonCode, setReasonCode] = useState(reasons[0] ?? '');
  const [templateKey, setTemplateKey] = useState(templates[0] ?? '');
  const [chosen, setChosen] = useState<KycDecisionName | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => setDismissed(false), [state]);
  const send = (decision: KycDecisionName, stepUpToken?: string) => {
    const form = new FormData();
    form.set('applicantId', applicantId);
    form.set('decision', decision);
    form.set('rationale', rationale);
    if (decision === 'APPROVE') form.set('tier', tier);
    if (decision === 'REJECT') form.set('reasonCode', reasonCode);
    if (decision === 'REQUEST_INFO') form.set('templateKey', templateKey);
    if (stepUpToken) form.set('stepUpToken', stepUpToken);
    startTransition(() => submit(form));
  };
  if (actions.length === 0) return null;
  if (state.done) {
    return (
      <Alert tone="success" className="mb-4" role="status">
        {t('console.kyc.decision.done')}
      </Alert>
    );
  }
  if (state.error === 'stepUp' && state.challengeId && verifyCode && chosen && !dismissed) {
    const challengeId = state.challengeId;
    return (
      <div className="mb-4">
        <StepUpForm
          verify={(code) => verifyCode(challengeId, code)}
          onVerified={(token) => send(chosen, token)}
          onRestart={() => send(chosen)}
          onCancel={() => setDismissed(true)}
        />
      </div>
    );
  }
  return (
    <Card className="mb-4 p-3.5">
      <form
        aria-labelledby={`${id}-title`}
        className="grid gap-3"
        onSubmit={(event) => event.preventDefault()}
      >
        <h3 id={`${id}-title`} className="text-sm font-bold">
          {t('console.kyc.decision.title')}
        </h3>
        {actions.includes('APPROVE') ? (
          <div>
            <Label htmlFor={`${id}-tier`}>{t('console.kyc.decision.tier')}</Label>
            <Select id={`${id}-tier`} value={tier} onChange={(e) => setTier(e.target.value)}>
              {tiers.map((v) => (
                <option key={v} value={v}>
                  {t(`console.kyc.tier.${v}` as MessageKey)}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {actions.includes('REJECT') ? (
          <div>
            <Label htmlFor={`${id}-reason`}>{t('console.kyc.decision.reasonCode')}</Label>
            <Select
              id={`${id}-reason`}
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value)}
            >
              {reasons.map((v) => (
                <option key={v} value={v}>
                  {t(`console.kyc.reason.${v}` as MessageKey)}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {actions.includes('REQUEST_INFO') ? (
          <div>
            <Label htmlFor={`${id}-template`}>{t('console.kyc.decision.template')}</Label>
            <Select
              id={`${id}-template`}
              value={templateKey}
              onChange={(e) => setTemplateKey(e.target.value)}
            >
              {templates.map((v) => (
                <option key={v} value={v}>
                  {t(`console.kyc.template.${v.replace('kyc.info.', '')}` as MessageKey)}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <div>
          <Label htmlFor={`${id}-rationale`}>{t('console.kyc.decision.rationale')}</Label>
          <Input
            id={`${id}-rationale`}
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            required
            minLength={10}
            maxLength={1000}
            autoComplete="off"
            aria-describedby={`${id}-hint`}
            aria-invalid={state.error === 'input' ? true : undefined}
          />
          <FieldHint id={`${id}-hint`}>{t('console.kyc.decision.hint')}</FieldHint>
        </div>
        <div aria-live="polite">
          {state.error === 'input' ? (
            <FieldError>{t('console.kyc.error.input')}</FieldError>
          ) : state.error && !dismissed ? (
            <Alert tone="danger">
              {t(`console.kyc.error.${state.error === 'stepUp' ? 'generic' : state.error}`)}
            </Alert>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.map((a) => (
            <Button
              key={a}
              type="button"
              disabled={pending}
              onClick={() => {
                setChosen(a);
                send(a);
              }}
              variant={a === 'REJECT' ? 'destructive' : a === 'APPROVE' ? 'default' : 'outline'}
            >
              {pending && chosen === a ? t('console.kyc.decision.pending') : t(LABEL[a])}
            </Button>
          ))}
        </div>
      </form>
    </Card>
  );
}
