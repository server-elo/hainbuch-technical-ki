#!/usr/bin/env node
// Runs daily at 18:00 Europe/Berlin via systemd timer on leo-vm:
// builds & saves the daily usage summary and pushes it to admin devices.
require("dotenv").config({ quiet: true });
const { runDailySummaryAndNotify } = require("../server/services/dailySummaryService.cjs");

(async () => {
  const dateArg = process.argv[2] && /^\d{4}-\d{2}-\d{2}$/.test(process.argv[2]) ? process.argv[2] : undefined;
  const { summary, pushSent } = await runDailySummaryAndNotify(dateArg, { sendPush: true });
  console.log(
    `[daily-summary] ${summary.date}: colleagues=${summary.totals.activeColleaguesToday}, ` +
    `questions=${summary.totals.colleagueQuestionsToday}/${summary.totals.questionsToday}, ` +
    `voice=${summary.totals.voiceSessionsToday}, errors=${summary.totals.errorsToday}, pushSent=${pushSent}`
  );
  process.exit(0);
})().catch((err) => {
  console.error("[daily-summary] failed:", err && (err.stack || err.message) || err);
  process.exit(1);
});
