import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = 5000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ===============================
// 🔑 API KEY FROM ENVIRONMENT
// ===============================
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const GEMINI_MODELS = [
  "gemini-2.0-flash",
  "gemini-1.5-flash",
  "gemini-1.5-pro",
];

// ===============================
// 🔧 MIDDLEWARE
// ===============================
app.use(cors());
app.use(express.json({ limit: "5mb" }));

// ===============================
// 📂 SERVE STATIC FILES from /public
// ===============================
app.use(express.static(path.join(__dirname, "public")));
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ===============================
// 🌐 GEMINI HELPER
// ===============================
async function callGemini(model = "gemini-2.0-flash", systemText, messages) {
  if (!GEMINI_API_KEY || GEMINI_API_KEY === "YOUR_GEMINI_API_KEY_HERE") {
    throw new Error("❌ Gemini API key not set! Open server.js and add your key on line 12.");
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;

  // Gemini needs strictly alternating user/model roles — merge consecutive same-role messages
  let contents = [];
  for (const m of messages) {
    const role = m.role === "assistant" ? "model" : "user";
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts[0].text += "\n" + m.content;
    } else {
      contents.push({ role, parts: [{ text: m.content }] });
    }
  }

  // Must start with user
  if (!contents.length || contents[0].role !== "user") {
    contents.unshift({ role: "user", parts: [{ text: "Hello" }] });
  }
  // Must end with user
  if (contents[contents.length - 1].role !== "user") {
    contents.push({ role: "user", parts: [{ text: "Continue." }] });
  }

  const body = {
    ...(systemText && { system_instruction: { parts: [{ text: systemText }] } }),
    contents,
    generationConfig: { temperature: 0.7, maxOutputTokens: 2048 },
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Gemini error ${res.status}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text ?? "").join("") ?? "";
  if (!text.trim()) throw new Error("Gemini returned empty response");
  return text;
}

// ===============================
// 📡 GET /api — called by script.js on page load
// ===============================
app.get("/api", (req, res) => {
  console.log("✅ /api pinged — server is alive");
  res.json({
    status: "ok",
    default: "gemini",
    providers: [{
      id: "gemini",
      name: "Google Gemini",
      default: "gemini-2.0-flash",
      models: GEMINI_MODELS,
    }],
  });
});

// ===============================
// 💬 POST /api/chat
// ===============================
app.post("/api/chat", async (req, res) => {
  try {
    const { model = "gemini-2.0-flash", system, messages } = req.body;
    if (!messages?.length) return res.status(400).json({ error: "messages required" });

    console.log(`💬 /api/chat | model: ${model} | msgs: ${messages.length}`);
    const reply = await callGemini(model, system, messages);
    res.json({ reply });
  } catch (err) {
    console.error("❌ /api/chat:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ===============================
// 🤖 POST /api/analyze
// ===============================
app.post("/api/analyze", async (req, res) => {
  try {
    const { schema, model = "gemini-2.0-flash" } = req.body;
    if (!schema) return res.status(400).json({ error: "schema required" });

    console.log(`🤖 /api/analyze | model: ${model}`);
    const analysis = await callGemini(
      model,
      "You are a senior database architect. Provide clear, professional documentation.",
      [{ role: "user", content: `Analyze this schema:\n\n${schema}` }]
    );
    res.json({ analysis });
  } catch (err) {
    console.error("❌ /api/analyze:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ===============================
// 🚀 START
// ===============================
app.listen(PORT, () => {
  const keySet = GEMINI_API_KEY !== "YOUR_GEMINI_API_KEY_HERE";
  console.log(`\n🚀 DataLens → http://localhost:${PORT}`);
  console.log(`🔑 API Key  : ${keySet ? "✅ Set" : "❌ NOT SET — add key to line 12!"}`);
  console.log(`📁 Serving  : ${path.join(__dirname, "public")}`);
  console.log(`📦 Models   : ${GEMINI_MODELS.join(", ")}\n`);
});