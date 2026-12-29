// Обучение и проверка. Запуск: npm run train. Результат: model/model.js.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from '../core/model.js';
import { makeHistory, TRAIN_TO, TEST_FROM } from '../data/history.js';
import { HORIZON_DAYS } from '../settings/work.js';

export const trainDemo = () => build({ history: makeHistory(), trainTo: TRAIN_TO, testFrom: TEST_FROM, horizonDays: HORIZON_DAYS });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const model = trainDemo();
  writeFileSync(new URL('./model.js', import.meta.url), `// Файл записан программой model/train.js. Руками не править.\nexport default ${JSON.stringify(model, null, 2)};\n`);
  console.log(model.version, model.admitted ? 'допущена' : 'не допущена');
  console.log(JSON.stringify(model.quality, null, 1));
}
