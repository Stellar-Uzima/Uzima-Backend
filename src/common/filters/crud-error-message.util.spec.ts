import { buildCrudErrorMessage, CrudErrorKind } from './crud-error-message.util';

describe('buildCrudErrorMessage (#1911)', () => {
  describe.each(['create', 'update', 'delete'] as const)('action "%s"', (action) => {
    it('mentions the action and detail for a validation failure', () => {
      const result = buildCrudErrorMessage(action, 'validation', 'patient record');

      expect(result.kind).toBe('validation');
      expect(result.message).toBe(
        `Could not ${action} patient record: one or more fields are invalid.`
      );
    });

    it('falls back to the generic subject when detail is empty', () => {
      const result = buildCrudErrorMessage(action, 'business_rule', '');

      expect(result.message).toBe(
        `Could not ${action} the requested item: this action isn't allowed right now.`
      );
    });
  });

  it('reports a not_found failure for the named resource', () => {
    expect(buildCrudErrorMessage('delete', 'not_found', 'clinic #42')).toEqual({
      kind: 'not_found',
      message: 'Could not delete clinic #42: it no longer exists.',
    });
  });

  it('maps an unknown kind (and undefined detail) to the generic retry message', () => {
    const unknownKind = 'server_exploded' as unknown as CrudErrorKind;

    expect(buildCrudErrorMessage('create', unknownKind, undefined)).toEqual({
      kind: 'unknown',
      message: 'Could not create the requested item. Please try again.',
    });
  });

  it('trims whitespace-only detail down to the generic subject', () => {
    const result = buildCrudErrorMessage('update', 'validation', '   ');

    expect(result.message).toBe(
      'Could not update the requested item: one or more fields are invalid.'
    );
  });
});
