import { optionalModule } from './optional-module.js';

// Import before connecting. Missing MIME support must not become an empty mailbox.
export const loadMailReaders = optionalModule('邮箱读取', async () => {
  const [{ ImapFlow }, { simpleParser }] = await Promise.all([import('imapflow'), import('mailparser')]);
  if (typeof ImapFlow !== 'function' || typeof simpleParser !== 'function') throw new Error('Incomplete mail reader');
  return { ImapFlow, simpleParser };
});
