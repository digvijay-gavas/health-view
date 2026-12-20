// Health View's part of View Back (the shared PC host, ../view-back). Mostly declarations: View Back
// keeps the PIN sealed, runs the developer viewer and draws their sections; this module adds only
// the journal check (scripts/pc.mjs). Code loads only when used, so registering never pulls it in.
export const module = {
  name: 'health-view',
  title: 'Health View',
  async admin(ctx) { return (await import('./scripts/pc.mjs')).healthAdmin(ctx); },
  // The Market View PIN unlocks the website's sign-in settings; the developer viewer types it into
  // the website's PIN screen. The journal itself needs no PIN (ARC-0003).
  secrets: [{id: 'pin', label: 'PIN for the local viewer', pattern: '[0-9]{4,12}', inputmode: 'numeric', maxlength: 12,
    hint: 'The Market View PIN. Saved so the local viewer gets past the PIN screen for you.',
    async check(pin) {
      const [{unlockClientId}, {oauthConfig}] = await Promise.all([import('./src/vault.js'), import('./src/oauth-config.js')]);
      try { await unlockClientId(oauthConfig, pin); } catch { throw new Error('WRONG_PIN'); }
    }}],
  viewer: {
    port: 5188,
    serve: ['src/'],
    csp: "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    steps: [{fill: 'app-pin', secret: 'pin'}, {submit: 'pin-form'}, {wait: 'google-panel'}, {click: 'google-sign-in'}],
  },
};
