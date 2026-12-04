const app = require('./app');
const env = require('./config/env');

const startServer = () => {
  // env.port deriva de process.env.PORT (defecto 3000). Render/Railway inyectan
  // su puerto; en Fly, PORT=3000 coincide con internal_port del [http_service].
  const server = app.listen(env.port, () => {
    console.log(`[StyleMate API] listening on port ${env.port} (${env.nodeEnv})`);
  });
  return server;
};

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
