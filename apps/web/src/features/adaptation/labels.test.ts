import { describe, expect, it } from 'vitest';
import { findBannedTerms } from '@playbook/contracts';
import {
  PROPOSAL_SCOPE_CHOICES,
  REQUIREMENT_STATUS_LABELS,
  WARNING_KIND_LABELS,
  adaptationPaths,
  basisExplanation,
  dataChoiceValue,
  dataSourceFrom,
  dataSourceHref,
  linkedSource,
  parameterUnit,
  progressSentence,
  settingFormValue,
  settingValueFrom,
  suggestedValue,
  valueKindOf,
} from './labels';

const form = (values: Record<string, string>) => ({ get: (name: string) => values[name] ?? null });

describe('adaptation screen words and rules', () => {
  it('a choice of company data travels in a form and back, and opens where it lives', () => {
    const sources = [
      { kind: 'dataset-column' as const, datasetId: 'd1', column: 'amount:net' },
      { kind: 'connector-tool' as const, connectionId: 'c1', toolId: 'list-records' },
      { kind: 'brain-entry' as const, entryId: 'e1' },
    ];
    for (const source of sources) expect(dataSourceFrom(dataChoiceValue(source))).toEqual(source);
    expect(dataSourceFrom('')).toBeNull();
    expect(dataSourceFrom('dataset:d1')).toBeNull();
    expect(dataSourceFrom('elsewhere:x:y')).toBeNull();
    expect(sources.map(dataSourceHref)).toEqual([
      '/data/d1',
      '/connections/c1',
      '/company/entries/e1',
    ]);
    expect(linkedSource({ source: sources[0] })).toEqual(sources[0]);
    expect(linkedSource({ source: { kind: 'dataset-column', datasetId: 'd1' } })).toBeNull();
    expect(linkedSource(undefined)).toBeNull();
    expect(adaptationPaths.adapt('r1')).toBe('/repositories/r1/adapt');
    expect(adaptationPaths.adapt('r1', { draft: 'x' })).toBe('/repositories/r1/adapt?draft=x');
  });

  it('a setting form gives the value fields of its kind, or the problem beside its field', () => {
    expect(settingValueFrom(form({ value: '1,250.5' }), 'number')).toEqual({
      value: { number: 1250.5 },
      issues: [],
    });
    expect(settingValueFrom(form({ value: 'lots' }), 'number').issues).toEqual([
      expect.objectContaining({ field: '/value', code: 'wrong-type' }),
    ]);
    expect(settingValueFrom(form({ value: '' }), 'text').issues).toEqual([
      expect.objectContaining({ field: '/value', code: 'required' }),
    ]);
    expect(settingValueFrom(form({ value: ' Firm ' }), 'text').value).toEqual({ text: 'Firm' });
    expect(settingValueFrom(form({ value: 'yes' }), 'yes-no').value).toEqual({ flag: true });
    expect(settingValueFrom(form({ value: 'no' }), 'yes-no').value).toEqual({ flag: false });
    expect(settingValueFrom(form({}), 'yes-no').issues).toHaveLength(1);
    expect(
      settingValueFrom(form({ value: 'Weekly' }), 'choice', { choices: ['Daily', 'Weekly'] }).value,
    ).toEqual({ text: 'Weekly' });
    expect(
      settingValueFrom(form({ value: 'Hourly' }), 'choice', { choices: ['Daily'] }).issues,
    ).toEqual([expect.objectContaining({ code: 'not-an-option' })]);
    expect(settingValueFrom(form({ value: '30' }), 'quantity', { unit: 'day' }).value).toEqual({
      quantity: { value: 30, unit: 'day' },
    });
    expect(settingValueFrom(form({ value: '30', unit: 'GBP' }), 'quantity').value).toEqual({
      quantity: { value: 30, unit: 'GBP' },
    });
    expect(settingValueFrom(form({ value: '30' }), 'quantity').issues).toEqual([
      expect.objectContaining({ field: '/unit', code: 'required' }),
    ]);
  });

  it("reads a parameter's kind, unit and suggestion, and a setting's value for its form", () => {
    expect(valueKindOf({ valueKind: 'quantity' })).toBe('quantity');
    expect(valueKindOf({ valueKind: 'something' })).toBe('text');
    expect(valueKindOf(undefined)).toBe('text');
    expect(parameterUnit({ maximum: { value: 9, unit: 'day' } })).toBe('day');
    expect(parameterUnit({})).toBeUndefined();
    expect(suggestedValue({ valueKind: 'number', defaultNumber: 45 })).toEqual({ number: 45 });
    expect(suggestedValue({ valueKind: 'text', defaultText: 'Polite' })).toEqual({
      text: 'Polite',
    });
    expect(suggestedValue({ valueKind: 'yes-no' })).toBeNull();
    expect(settingFormValue({ flag: false })).toBe('no');
    expect(settingFormValue({ number: 3 })).toBe('3');
    expect(settingFormValue({ quantity: { value: 2, unit: 'day' } })).toBe('2');
    expect(settingFormValue({ text: 'Firm' })).toBe('Firm');
    expect(settingFormValue(undefined)).toBe('');
    expect(progressSentence({ requirements: 3, linked: 1, parameters: 1, set: 0 })).toBe(
      '1 of 3 requirements linked to your data, 0 of 1 setting chosen.',
    );
  });

  it('uses no banned words', () => {
    const words = [
      ...Object.values(REQUIREMENT_STATUS_LABELS),
      ...Object.values(WARNING_KIND_LABELS),
      ...PROPOSAL_SCOPE_CHOICES.map((c) => c.label),
      ...(['verified-fact', 'assumption', 'industry-knowledge', 'expert-knowledge'] as const).map(
        basisExplanation,
      ),
      progressSentence({ requirements: 2, linked: 2, parameters: 2, set: 2 }),
    ];
    expect(words.flatMap(findBannedTerms)).toEqual([]);
  });
});
