import { describe, expect, it } from 'vitest';
import { normalizeDelayHours, pickFollowupDefaults } from './shared';

describe('normalizeDelayHours', () => {
  it('keeps supported delay values', () => {
    expect(normalizeDelayHours(3)).toBe(3);
  });

  it('falls back to 1 for unknown values', () => {
    expect(normalizeDelayHours(5)).toBe(1);
    expect(normalizeDelayHours('nope')).toBe(1);
  });
});

describe('pickFollowupDefaults', () => {
  it('returns null when there are no rows', () => {
    expect(pickFollowupDefaults(null)).toBeNull();
    expect(pickFollowupDefaults([])).toBeNull();
  });

  it('skips bare toggle rows with no message or template', () => {
    const picked = pickFollowupDefaults([
      { delay_hours: 1, message_text: '', template_name: null, template_language: null },
      { delay_hours: 6, message_text: 'Are you still interested?', template_name: null, template_language: null },
    ]);
    expect(picked).toEqual({
      delay_hours: 6,
      message_text: 'Are you still interested?',
      template_name: null,
      template_language: null,
    });
  });

  it('accepts a template-only configuration', () => {
    const picked = pickFollowupDefaults([
      { delay_hours: 12, message_text: '', template_name: 'follow_up', template_language: 'en' },
    ]);
    expect(picked).toEqual({
      delay_hours: 12,
      message_text: '',
      template_name: 'follow_up',
      template_language: 'en',
    });
  });

  it('returns null when every row is empty', () => {
    expect(
      pickFollowupDefaults([
        { delay_hours: 2, message_text: '   ', template_name: null, template_language: null },
      ]),
    ).toBeNull();
  });
});
