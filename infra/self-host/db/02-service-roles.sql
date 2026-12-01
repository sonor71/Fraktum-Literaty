\set ON_ERROR_STOP on
\getenv collab_password COLLAB_DB_PASSWORD
\getenv voice_password VOICE_DB_PASSWORD
\getenv bot_password BOT_DB_PASSWORD
\getenv worker_password WORKER_DB_PASSWORD
CREATE ROLE literary_worker LOGIN NOINHERIT PASSWORD :'worker_password';
CREATE ROLE lit_collab_sync NOLOGIN;
CREATE ROLE lit_voice_api NOLOGIN;
CREATE ROLE lit_bot_api NOLOGIN;
CREATE ROLE literary_collab LOGIN PASSWORD :'collab_password';
CREATE ROLE literary_voice LOGIN PASSWORD :'voice_password';
CREATE ROLE literary_bot LOGIN PASSWORD :'bot_password';
GRANT lit_collab_sync TO literary_collab;
GRANT lit_voice_api TO literary_voice;
GRANT lit_bot_api TO literary_bot;
