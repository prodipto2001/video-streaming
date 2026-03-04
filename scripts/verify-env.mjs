const REQUIRED_IN_PRODUCTION = [
  "REDIS_URL",
  "ROOM_TOKEN_SECRET",
  "TURN_URLS",
  "TURN_SHARED_SECRET",
];

const OPTIONAL_BUT_RECOMMENDED = ["DATABASE_URL"];

function check() {
  const missingRequired = REQUIRED_IN_PRODUCTION.filter(
    (key) => !process.env[key] || String(process.env[key]).trim() === "",
  );
  const missingOptional = OPTIONAL_BUT_RECOMMENDED.filter(
    (key) => !process.env[key] || String(process.env[key]).trim() === "",
  );

  if (missingRequired.length > 0) {
    console.error("Missing required production environment variables:");
    for (const key of missingRequired) {
      console.error(`- ${key}`);
    }
    process.exit(1);
  }

  if (missingOptional.length > 0) {
    console.warn("Optional but recommended variables are missing:");
    for (const key of missingOptional) {
      console.warn(`- ${key}`);
    }
  }

  console.log("Environment verification passed.");
}

check();
