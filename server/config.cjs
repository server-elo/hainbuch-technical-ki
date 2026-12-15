// Centralized server configuration
const path = require("path");
require("dotenv").config();

const ROOT_DIR = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || 3002);
const LLM_URL = process.env.LLM_URL || "http://127.0.0.1:8317/v1/chat/completions";
const MODEL_ID = process.env.MODEL_ID || "gemini-4-hydrogen-xhigh(low)";
const MODEL_QA = process.env.MODEL_QA || MODEL_ID;
const MODEL_FALLBACK = process.env.MODEL_FALLBACK || MODEL_ID;
const APP_KEY = (process.env.APP_KEY || "").trim();
const ADMIN_KEY = (process.env.ADMIN_KEY || "").trim();
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || "lorencndoj0@gmail.com,ndojlorenc0@gmail.com")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const TRUST_LOOPBACK = process.env.TRUST_LOOPBACK === "1";
const RATE_PER_HOUR = Number(process.env.RATE_MAX_PER_HOUR || 120);
const RATE_PER_HOUR_IP = Number(process.env.RATE_MAX_PER_HOUR_IP || 40);
const RATE_PER_DAY = Number(process.env.RATE_MAX_PER_DAY || 2500);
const RATE_PER_DAY_IP = Number(process.env.RATE_MAX_PER_DAY_IP || 120);
const RATE_PER_DAY_AUTH = Number(process.env.RATE_MAX_PER_DAY_AUTH || 250);
const FEEDBACK_MAX_PER_HOUR = Number(process.env.FEEDBACK_MAX_PER_HOUR || 60);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "https://hainbuchki.web.app,https://hainbuchki.firebaseapp.com")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const KB_PATH = process.env.KB_PATH || path.join(ROOT_DIR, "data", "hainbuch_products.json");
const IMG_PATH = process.env.IMG_PATH || path.join(ROOT_DIR, "hainbuch-images.json");
const SHOP_DIR = process.env.SHOP_DIR || path.join(ROOT_DIR, "catalog", "shop");
const SHOP_JSON = process.env.SHOP_JSON || path.join(ROOT_DIR, "catalog", "shop_accessories.json");
const CATALOG_JSON = process.env.CATALOG_JSON || path.join(ROOT_DIR, "catalog", "products_de.json");
const MAP_JSON = process.env.MAP_JSON || path.join(ROOT_DIR, "catalog", "map.json");
const PDFS_FULL_JSON = process.env.PDFS_FULL_JSON || path.join(ROOT_DIR, "catalog", "pdfs_full.json");
const METALL_TABELLEN_JSON = process.env.METALL_TABELLEN_JSON || path.join(ROOT_DIR, "catalog", "metall_tabellen.json");
const CNC_MASCHINEN_JSON = process.env.CNC_MASCHINEN_JSON || path.join(ROOT_DIR, "catalog", "cnc_maschinen_spindeln.json");
const WARTUNG_DIAGNOSE_JSON = process.env.WARTUNG_DIAGNOSE_JSON || path.join(ROOT_DIR, "catalog", "wartung_diagnose.json");
const WETTBEWERB_JSON = process.env.WETTBEWERB_JSON || path.join(ROOT_DIR, "catalog", "wettbewerb_umruestung.json");
const SPECS_TABLES_JSON = process.env.SPECS_TABLES_JSON || path.join(ROOT_DIR, "catalog", "hainbuch_specs_tables.json");
const HERO_DIR = path.join(ROOT_DIR, "catalog");
const DIST_DIR = path.join(ROOT_DIR, "dist");

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const VOICE_MODEL = (process.env.VOICE_MODEL || "models/gemini-3.8-live").trim();
const VOICE_FALLBACK_MODEL = (process.env.VOICE_FALLBACK_MODEL || "models/gemini-3.1-flash-live-preview").trim();
const VOICE_PIN = (process.env.VOICE_PIN || "").trim();
const REQUIRE_LOGIN_FOR_CHAT = process.env.REQUIRE_LOGIN_FOR_CHAT !== "0";
const ALLOW_FILE_UPLOADS = process.env.ALLOW_FILE_UPLOADS === "1";
const REGISTER_INVITE_CODE = (process.env.REGISTER_INVITE_CODE || "").trim();
const MICROSOFT_CLIENT_ID = (process.env.MICROSOFT_CLIENT_ID || "").trim();
const MICROSOFT_CLIENT_SECRET = (process.env.MICROSOFT_CLIENT_SECRET || "").trim();
const MICROSOFT_TENANT = (process.env.MICROSOFT_TENANT || "common").trim();

module.exports = {
  ROOT_DIR,
  PORT,
  LLM_URL,
  MODEL_ID,
  MODEL_QA,
  MODEL_FALLBACK,
  APP_KEY,
  ADMIN_KEY,
  ADMIN_EMAILS,
  BASE_URL,
  TRUST_LOOPBACK,
  RATE_PER_HOUR,
  RATE_PER_HOUR_IP,
  RATE_PER_DAY,
  RATE_PER_DAY_IP,
  RATE_PER_DAY_AUTH,
  FEEDBACK_MAX_PER_HOUR,
  ALLOWED_ORIGINS,
  KB_PATH,
  IMG_PATH,
  SHOP_DIR,
  SHOP_JSON,
  CATALOG_JSON,
  MAP_JSON,
  PDFS_FULL_JSON,
  METALL_TABELLEN_JSON,
  CNC_MASCHINEN_JSON,
  WARTUNG_DIAGNOSE_JSON,
  WETTBEWERB_JSON,
  SPECS_TABLES_JSON,
  HERO_DIR,
  DIST_DIR,
  GEMINI_API_KEY,
  VOICE_MODEL,
  VOICE_FALLBACK_MODEL,
  VOICE_PIN,
  REQUIRE_LOGIN_FOR_CHAT,
  ALLOW_FILE_UPLOADS,
  REGISTER_INVITE_CODE,
  MICROSOFT_CLIENT_ID,
  MICROSOFT_CLIENT_SECRET,
  MICROSOFT_TENANT,
};
