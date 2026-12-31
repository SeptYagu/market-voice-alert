import { archiveAuctionDay } from '../server/auctionArchive.js';

const [configPath, day, ...rest] = process.argv.slice(2);
if (!configPath || rest.length) {
  console.error('Usage: npm run auction:archive -- /absolute/private/config.json [YYYY-MM-DD]');
  process.exitCode = 1;
} else {
  try {
    // Counts only: do not print the user's private symbol list or market records.
    console.log(JSON.stringify(await archiveAuctionDay(configPath, day)));
  } catch (error) {
    console.error('Private auction archive not completed:', error?.message || String(error));
    process.exitCode = 1;
  }
}
