import KotDailyCounter from "../models/KotDailyCounter.model.js";
import { isTestModeActive } from "./testMode.js";

const KOT_TIMEZONE = "Asia/Kolkata";

export const getKotDateKey = (value = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: KOT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));

export const allocateDailyKotNumber = async ({
  restaurantId,
  printedAt = new Date(),
  session = null,
}) => {
  const dateKey = getKotDateKey(printedAt);
  // Test mode counts KOTs on its own daily counter so real KOT numbers
  // are never used up.
  const counterKey = isTestModeActive() ? `TEST-${dateKey}` : dateKey;
  const query = { restaurant: restaurantId, dateKey: counterKey };
  const update = {
    $setOnInsert: { restaurant: restaurantId, dateKey: counterKey },
    $inc: { lastSerial: 1 },
  };
  const options = { new: true, upsert: true };

  const counter = session
    ? await KotDailyCounter.findOneAndUpdate(query, update, { ...options, session })
    : await KotDailyCounter.findOneAndUpdate(query, update, options);

  return {
    dateKey,
    dailySerial: Number(counter?.lastSerial || 1),
  };
};

// KOTs printed offline already have numbers: online numbering carries on after them.
export const advanceKotCounter = async ({ restaurantId, kots = [], session = null }) => {
  for (const kot of kots) {
    const number = Math.floor(Number(kot?.number));
    if (!(number > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(kot.dateKey)) continue;
    await KotDailyCounter.updateOne(
      { restaurant: restaurantId, dateKey: kot.dateKey },
      { $max: { lastSerial: number } },
      { upsert: true, session }
    );
  }
};
