import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '../api/errors';
import { describeError } from './errors';
import { createTranslator } from './translator';

const de = createTranslator('de-AT');
const en = createTranslator('en');
const api = (status: number, reason: string, message: string, extra: Record<string, unknown> = {}) => new ApiError(status, { reason, message, ...extra } as never);

describe('describeError', () => {
  it('a known reason gets its own sentence in the current language', () => {
    expect(describeError(api(401, 'invalid_credentials', 'x'), de).message).toBe('E-Mail-Adresse oder Passwort stimmen nicht.');
    expect(describeError(api(401, 'invalid_credentials', 'x'), en).message).toBe('Email address or password are wrong.');
  });

  it('the sign-in answers do not tell an unknown address from a wrong password', () => {
    // The server gives one reason for both; the text must not hint at which one it was.
    expect(describeError(api(401, 'invalid_credentials', 'x'), de).message).not.toMatch(/unbekannt|existiert nicht|kein Konto/iu);
  });

  it('a known domain code gets its own sentence and keeps the server text as detail', () => {
    const described = describeError(api(422, 'domain_error', 'A period starting 2026-01-01 exists.', { code: 'tax_profile_overlap' }), de);
    expect(described.message).toContain('Periode');
    expect(described.detail).toBe('A period starting 2026-01-01 exists. (tax_profile_overlap)');
  });

  it('the refusals of the depreciation (ADR-0028) have German and English sentences, also the guard of a reversal', () => {
    for (const code of ['depreciation_too_early', 'depreciation_account_missing', 'depreciation_missing', 'asset_has_depreciation', 'asset_disposed', 'disposal_kind_not_supported', 'asset_not_active', 'asset_already_disposed', 'asset_not_disposed', 'disposal_before_in_service', 'disposal_before_acquisition', 'disposal_proceeds_invalid', 'depreciation_after_disposal', 'disposal_account_missing', 'take_over_date_invalid', 'remaining_value_invalid', 'remaining_life_missing', 'asset_not_taken_over', 'candidate_not_found', 'candidate_taken_over', 'candidate_dismissed']) {
      for (const translator of [de, en]) {
        const described = describeError(api(422, 'domain_error', 'Server text.', { code }), translator);
        expect(described.message).not.toContain('Server text.');
        expect(described.detail).toBe(`Server text. (${code})`);
      }
    }
    expect(describeError(api(422, 'domain_error', 'x', { code: 'asset_has_depreciation' }), de).message).toBe('Für diese Anlage ist Abschreibung gebucht. Stornieren Sie zuerst die Abschreibung, dann den Einkauf.');
  });

  it('an unknown domain code shows the server message and the code', () => {
    const described = describeError(api(422, 'domain_error', 'The booking is outside the fiscal year.', { code: 'outside_fiscal_year' }), de);
    expect(described.message).toBe('The booking is outside the fiscal year. (outside_fiscal_year)');
  });

  it('an unknown reason shows the server message and the reason', () => {
    expect(describeError(api(418, 'teapot', 'I am a teapot.'), en).message).toBe('I am a teapot. (teapot)');
  });

  it('429 says how long to wait', () => {
    const described = describeError(api(429, 'too_many_attempts', 'Wait', { retryAfterSeconds: 30 }), de);
    expect(described).toMatchObject({ retryAfterSeconds: 30, message: 'Zu viele Versuche. Bitte warten Sie 30 Sekunden.' });
    expect(describeError(api(429, 'too_many_attempts', 'Wait', { retryAfterSeconds: 1 }), en).message).toBe('Too many attempts. Please wait 1 second.');
  });

  it('500 gives the reference so that the operator can find the log line', () => {
    const described = describeError(api(500, 'internal_error', 'Unexpected error.', { ref: 'a1b2c3d4' }), de);
    expect(described.ref).toBe('a1b2c3d4');
    expect(described.message).not.toContain('Unexpected');
  });

  it('password problems have their own sentences', () => {
    expect(describeError(api(400, 'invalid_password', 'x', { code: 'too_short' }), de).message).toContain('zu kurz');
    expect(describeError(api(400, 'invalid_password', 'x', { code: 'is_email' }), en).message).toContain('email');
  });

  it('a wrong code with attempts left says how many', () => {
    expect(describeError(api(401, 'invalid_code', 'x', { attemptsLeft: 2 }), de).message).toBe('Der Code stimmt nicht. Noch 2 Versuche.');
  });

  it('a rejected input keeps the server text, which names the field', () => {
    expect(describeError(api(400, 'invalid_input', 'id: Invalid UUID'), de).detail).toBe('id: Invalid UUID');
  });

  it('no answer and anything else', () => {
    expect(describeError(new NetworkError(), de).message).toContain('nicht erreichbar');
    expect(describeError(new Error('boom'), de).message).toBe('Etwas ist schiefgegangen. Versuchen Sie es noch einmal.');
  });
});
