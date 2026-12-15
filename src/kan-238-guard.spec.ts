// Deliberately failing test: proves a red CI run blocks merging (KAN-238). Never merge.
describe('KAN-238 merge guard', () => {
  it('fails on purpose', () => {
    expect(1).toBe(2);
  });
});
