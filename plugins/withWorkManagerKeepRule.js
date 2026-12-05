const { withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

const rule = '-keep class androidx.work.impl.WorkDatabase_Impl { *; }';

module.exports = (config) =>
  withDangerousMod(config, [
    'android',
    async (config) => {
      const rulesPath = path.join(
        config.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );
      const rules = await fs.readFile(rulesPath, 'utf8');

      if (!rules.includes(rule)) {
        await fs.appendFile(rulesPath, `${rules.endsWith('\n') ? '' : '\n'}${rule}\n`);
      }

      return config;
    },
  ]);
