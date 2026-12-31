/**
 * Nombres que muchos comparten: ser dueño de `tienda.myshopify.com` no hace propio todo `myshopify.com`.
 * Es una lista corta a propósito. Lo que falte aquí se corrige agregándolo, y mientras tanto el diálogo que
 * confirma un sitio dice que cubre también sus subdominios.
 */
const SECOND_LEVEL = /^(?:ac|co|com|edu|gen|go|gob|gov|ind|info|mil|ne|net|nom|or|org|web)$/;

const HOSTING: ReadonlySet<string> = new Set([
  'a.run.app',
  'amazonaws.com',
  'appspot.com',
  'azurestaticapps.net',
  'azurewebsites.net',
  'blogspot.com',
  'cloudfront.net',
  'firebaseapp.com',
  'fly.dev',
  'framer.app',
  'framer.website',
  'github.io',
  'gitlab.io',
  'herokuapp.com',
  'lovable.app',
  'mitiendanube.com',
  'myshopify.com',
  'myvtex.com',
  'netlify.app',
  'ngrok-free.app',
  'ngrok.io',
  'onrender.com',
  'pages.dev',
  'run.app',
  's3.amazonaws.com',
  'square.site',
  'squarespace.com',
  'vercel.app',
  'vtexcommercestable.com.br',
  'web.app',
  'webflow.io',
  'weebly.com',
  'wixsite.com',
  'wordpress.com',
  'workers.dev',
]);

export function isPublicSuffix(host: string): boolean {
  const labels = host.split('.');
  if (labels.length === 1) return true;
  if (labels.length === 2 && labels[1]!.length === 2 && SECOND_LEVEL.test(labels[0]!)) return true;
  return HOSTING.has(host);
}
