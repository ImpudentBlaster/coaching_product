import type { Response } from 'express';

const hiddenFields = new Map<string, unknown>([
  ['email', ''], ['phone', null], ['birthDate', null], ['birth_date', null],
  ['dateOfBirth', null], ['date_of_birth', null], ['age', null],
  ['personalDetails', ''], ['personal_details', ''], ['address', null],
  ['postalAddress', null], ['emergencyContact', null],
]);
const credentials = new Set(['token', 'tokenHash', 'passwordHash', 'password_hash', 'resetToken']);
const personalLabel = /\b(e-?mail|phone|mobile|contact|address|date of birth|birth\s?date|dob|age|passport|emergency contact)\b/i;
function record(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)); }
function privateAnswerIds(form: unknown): Set<string> {
  if (!record(form) || !Array.isArray(form.fields)) return new Set();
  return new Set(form.fields.filter((field: unknown) => record(field) && typeof field.id === 'string' && (personalLabel.test(field.id) || (typeof field.label === 'string' && personalLabel.test(field.label))))
    .map((field: { id: string }) => field.id));
}
export function redactCheckinPersonalAnswers(snapshot: Record<string, unknown>, form: unknown): Record<string, unknown> {
  const privateIds = privateAnswerIds(form);
  return Object.fromEntries(Object.entries(snapshot).map(([key, value]) => {
    if (['data', 'answers', 'submitted_snapshot'].includes(key) && record(value)) return [key, Object.fromEntries(Object.entries(value).map(([id, answer]) => [id, privateIds.has(id) ? null : answer]))];
    if (key === 'flags' && Array.isArray(value)) return [key, value.filter((flag: unknown) => !record(flag) || !privateIds.has(String(flag.id)))];
    return [key, value];
  }));
}

// Apply to every helper JSON response, including nested snapshots and mutation
// results. Coaching answers, measurements, photos and messages remain available.
export function redactClientPersonalDetails(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactClientPersonalDetails);
  if (!value || typeof value !== 'object' || value instanceof Date || Buffer.isBuffer(value)) return value;
  const source = record(value) ? redactCheckinPersonalAnswers(value, value.form ?? value.form_snapshot) : value;
  return Object.fromEntries(Object.entries(source).filter(([key]) => !credentials.has(key)).map(([key, item]) =>
    [key, hiddenFields.has(key) ? hiddenFields.get(key) : redactClientPersonalDetails(item)]));
}
const protectedResponses = new WeakSet<Response>();
export function protectHelperResponse(response: Response): void {
  if (protectedResponses.has(response)) return;
  protectedResponses.add(response);
  const json = response.json.bind(response);
  response.set('Cache-Control', 'private, no-store');
  response.json = (body: unknown) => json(redactClientPersonalDetails(body));
}
