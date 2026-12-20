// Health View's part of View Back (the shared PC host, ../view-back). Mostly declarations: View Back
// keeps the PIN sealed, runs the inbox once a day, keeps the model choice, runs the developer viewer
// and draws their sections; this module adds the journal check and the inbox work (scripts/pc.mjs).
// Code loads only when used, so registering never pulls it in.
export const module = {
  name: 'health-view',
  title: 'Health View',
  async admin(ctx) { return (await import('./scripts/pc.mjs')).healthAdmin(ctx); },
  // The inbox (VB-002, EP-4): uploads from the website are read by Claude Code on this PC once a day,
  // or when "Process inbox now" is pressed, each with the skill for its kind; facts go on the
  // timeline at once, trusted or unverified.
  schedule: {
    daily: '21:00', title: 'Inbox processing', runLabel: 'Process inbox now',
    text: 'Reads new uploads from the Health View inbox with Claude Code on this PC, using the skill for each kind of upload. Facts go on the timeline straight away: trusted when a trusted skill read them and every check passed, otherwise unverified until you check them on the website.',
    async run(ctx) { return (await import('./scripts/pc.mjs')).runInbox(ctx); },
  },
  settings: [{id: 'model', label: 'Claude model for the inbox', type: 'select', default: 'sonnet',
    options: [{value: 'sonnet', label: 'Sonnet (default)'}, {value: 'opus', label: 'Opus'}, {value: 'haiku', label: 'Haiku'}],
    hint: 'Used with your Claude Code login on this PC.'},
    {id: 'instructions', label: 'Standing instructions for Claude', type: 'textarea',
      hint: 'Rules for every upload, whatever its kind. Rules for one kind of upload belong in its skill. Kept sealed on this PC.'}],
  // Inbox skills (EP-4): how each kind of upload is read, kept in the view-back repo (skills/health-view/).
  skills: true,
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
