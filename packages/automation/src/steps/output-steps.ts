/**
 * Steps that leave something for people (C5 risk "write", or "consequential" for email to outside
 * addresses): report, notify and email. In a test run none of them saves or sends anything: each
 * works out exactly what it would do, and returns that, labelled, as a simulated result.
 */
import {
  validationError,
  type Recipients,
  type SourceRef,
  type StepContext,
  type StepExecutor,
  type Value,
} from '@hub/contracts';
import { analyseFormula } from '../formulas/analyse.js';
import { isExpression } from '../validate/rules.js';
import { extended } from './extended.js';
import { failed, guarded } from './results.js';
import {
  AI_GENERATED_KEY,
  asText,
  carriesAiMark,
  describeValue,
  resolveValue,
  type AiGeneratedMark,
} from './values.js';

/** Words for a C7 role in a sentence. */
const ROLE_WORDS: Record<string, string> = {
  owner: 'owners',
  admin: 'admins',
  approver: 'approvers',
  editor: 'editors',
  viewer: 'viewers',
};

/** Who a set of recipients is, in a sentence. */
export function recipientsInWords(recipients: Recipients, addresses: readonly string[] = []) {
  const parts: string[] = [];
  const roles = (recipients.roles ?? []).map((r) => ROLE_WORDS[r] ?? r);
  if (roles.length > 0) parts.push(`the organisation's ${roles.join(' and ')}`);
  const people = recipients.userIds?.length ?? 0;
  if (people > 0) parts.push(`${people} named ${people === 1 ? 'person' : 'people'}`);
  if (addresses.length > 0)
    parts.push(
      `${addresses.length} outside ${addresses.length === 1 ? 'address' : 'addresses'} (${addresses.join(', ')})`,
    );
  return parts.length > 0 ? parts.join(', ') : 'nobody';
}

function quote(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return `"${flat.length > max ? `${flat.slice(0, max - 3)}...` : flat}"`;
}

/** The AI-generated marks of the earlier steps a value's formula uses. */
function aiMarksUsed(value: Value | undefined, ctx: StepContext): AiGeneratedMark[] {
  if (!isExpression(value)) return [];
  const marks: AiGeneratedMark[] = [];
  const steps = ctx.scope.steps;
  const ids = analyseFormula(value.expr).references.flatMap((r) =>
    r.kind === 'step' ? [r.stepId] : r.kind === 'all-steps' ? Object.keys(steps) : [],
  );
  for (const id of new Set(ids)) {
    const output = steps[id]?.output as Record<string, unknown> | undefined;
    const mark = output?.[AI_GENERATED_KEY] as AiGeneratedMark | undefined;
    if (mark && typeof mark === 'object') marks.push(mark);
  }
  return marks;
}

const runSource = (ctx: StepContext, stepId: string): SourceRef => ({
  kind: 'run',
  runId: ctx.runId,
  stepId,
});

// ------------------------------------------------------------ report

/**
 * Report: a document saved to the organisation with its sources. A section that uses what an AI
 * task wrote keeps the AI-generated mark, and the AI steps it used are listed among its sources;
 * the services add every source the run's steps recorded.
 */
export const reportStep: StepExecutor<'report'> = {
  kind: 'report',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const sections: { heading: string; body: unknown }[] = [];
      const aiSteps = new Set<string>();
      for (const [i, section] of step.config.sections.entries()) {
        let body = await resolveValue(section.body, ctx);
        if (body === undefined)
          throw validationError([
            {
              field: `/config/sections/${i}/body`,
              code: 'required',
              message: `The section "${section.heading}" has nothing in it: its formula gave no result.`,
            },
          ]);
        const marks = aiMarksUsed(section.body, ctx);
        for (const mark of marks) aiSteps.add(mark.stepId);
        if (marks.length > 0 && !carriesAiMark(body))
          body = { value: body, [AI_GENERATED_KEY]: marks[0] };
        if (carriesAiMark(body)) {
          const own = (body as Record<string, unknown>)[AI_GENERATED_KEY] as
            AiGeneratedMark | undefined;
          if (own?.stepId) aiSteps.add(own.stepId);
        }
        sections.push({ heading: section.heading, body });
      }
      const sources = [...aiSteps].map((id) => runSource(ctx, id));
      const shareWith = step.config.shareWith;
      const sharing =
        shareWith && ((shareWith.roles?.length ?? 0) > 0 || (shareWith.userIds?.length ?? 0) > 0)
          ? shareWith
          : undefined;

      if (ctx.mode === 'test')
        return {
          status: 'simulated',
          output: {
            title: step.config.title,
            sections,
            sources,
            ...(sharing ? { shareWith: sharing } : {}),
          },
          description: `Test run: would save the report ${quote(step.config.title)} with ${sections.length} ${
            sections.length === 1 ? 'section' : 'sections'
          } and its sources${sharing ? `, and tell ${recipientsInWords(sharing)} about it` : ''}. Nothing was saved.`,
        };

      const { reportId } = await ctx.services.saveReport({
        title: step.config.title,
        sections,
        sources,
      });
      // The report is saved. If telling people about it fails, the step still succeeds (trying it
      // again would save the report twice) and its output says who could not be told and why.
      let shared: { told: boolean; problem?: string } | undefined;
      if (sharing) {
        try {
          await ctx.services.notify(sharing, `New report: ${step.config.title}`);
          shared = { told: true };
        } catch (error) {
          shared = { told: false, problem: failed(error).error.message };
        }
      }
      return {
        status: 'succeeded',
        output: { reportId, title: step.config.title, ...(shared ? { shared } : {}) },
        ...(sources.length > 0 ? { sources } : {}),
      };
    }),
};

// ------------------------------------------------------------ notify

/** Notify: an in-app message to members holding roles and to named people. */
export const notifyStep: StepExecutor<'notify'> = {
  kind: 'notify',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const value = await resolveValue(step.config.message, ctx);
      const message = asText(value);
      if (!message)
        throw validationError([
          {
            field: '/config/message',
            code: 'required',
            message: `The message is empty: it gave ${describeValue(value)}.`,
          },
        ]);
      const recipients = step.config.recipients;
      const to = recipientsInWords(recipients);
      if (ctx.mode === 'test')
        return {
          status: 'simulated',
          output: { recipients, message },
          description: `Test run: would send ${to} the message ${quote(message)}. Nothing was sent.`,
        };
      await ctx.services.notify(recipients, message);
      return { status: 'succeeded', output: { recipients, message } };
    }),
};

// ------------------------------------------------------------ email

/** A plain email address: something@somewhere.tld. The same form @hub/core checks. */
const ADDRESS = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/;

/** Email: to members (by role or by name) and, after an approval, to outside addresses. */
export const emailStep: StepExecutor<'email'> = {
  kind: 'email',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const { to } = step.config;
      let addresses: string[] = [];
      if (Array.isArray(to.addresses)) addresses = to.addresses;
      else if (to.addresses) {
        const value = await ctx.services.evaluate(to.addresses.expr, {
          inputs: ctx.scope.inputs,
          steps: ctx.scope.steps,
          ...(ctx.scope.item !== undefined ? { item: ctx.scope.item } : {}),
        });
        const list =
          value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];
        if (!list.every((a) => typeof a === 'string'))
          throw validationError([
            {
              field: '/config/to/addresses/expr',
              code: 'wrong-type',
              message: 'The outside addresses must be a list of email addresses.',
            },
          ]);
        addresses = list as string[];
      }
      addresses = [...new Set(addresses.map((a) => a.trim()).filter(Boolean))];
      const bad = addresses
        .map((address, i) => ({ address, i }))
        .filter(({ address }) => !ADDRESS.test(address));
      if (bad.length > 0)
        throw validationError(
          bad.map(({ address, i }) => ({
            field: `/config/to/addresses/${i}`,
            code: 'invalid-format' as const,
            message: `"${address}" is not an email address.`,
          })),
        );

      const subjectValue = await resolveValue(step.config.subject, ctx);
      const bodyValue = await resolveValue(step.config.body, ctx);
      const subject = asText(subjectValue);
      let body = asText(bodyValue);
      const problems = [
        ...(subject
          ? []
          : [
              {
                field: '/config/subject',
                code: 'required' as const,
                message: 'The subject is empty.',
              },
            ]),
        ...(body
          ? []
          : [
              {
                field: '/config/body',
                code: 'required' as const,
                message: 'The email has no text.',
              },
            ]),
      ];
      if (problems.length > 0) throw validationError(problems);
      if (carriesAiMark(bodyValue) || aiMarksUsed(step.config.body, ctx).length > 0)
        body = `${body}\n\nParts of this email were written by AI.`;

      const recipients: Recipients = {
        ...(to.roles?.length ? { roles: to.roles } : {}),
        ...(to.userIds?.length ? { userIds: to.userIds } : {}),
      };
      const who = recipientsInWords(recipients, addresses);
      if (!to.roles?.length && !to.userIds?.length && addresses.length === 0)
        throw validationError([
          { field: '/config/to', code: 'required', message: 'This email has nobody to go to.' },
        ]);

      if (ctx.mode === 'test')
        return {
          status: 'simulated',
          output: { to: { ...recipients, addresses }, subject, body },
          description: `Test run: would email ${who} with the subject ${quote(subject)}. Nothing was sent.`,
        };

      let userIds = to.userIds ?? [];
      if (to.roles?.length) {
        const services = extended(ctx.services);
        if (!services)
          throw validationError([
            {
              field: '/config/to/roles',
              code: 'invalid',
              message:
                'This runner cannot find the people who hold a role, so it cannot email them.',
            },
          ]);
        userIds = [...new Set([...userIds, ...(await services.resolveRecipients(recipients))])];
      }
      if (userIds.length === 0 && addresses.length === 0)
        throw validationError([
          {
            field: '/config/to',
            code: 'required',
            message: `Nobody holds these roles, so this email has nobody to go to (${who}).`,
          },
        ]);
      await ctx.services.sendEmail({ userIds, addresses }, subject, body);
      return {
        status: 'succeeded',
        output: { to: { userIds, addresses }, subject },
      };
    }),
};
