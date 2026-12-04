const defaultApp = require('../../src/app');

/**
 * Levanta la app en un puerto efímero (0) sobre loopback, sin red externa.
 */
const startTestServer = async (app = defaultApp) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const requestJson = async (baseUrl, path, { method = 'POST', body, headers = {} } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch (error) {
    json = null;
  }
  return { status: response.status, body: json, raw };
};

module.exports = { startTestServer, requestJson };
