import express from "express";
import cors from "cors";
import multer from "multer";
import dotenv from "dotenv";
import { PDFParse } from "pdf-parse";
import Groq from "groq-sdk";
import crypto from "crypto";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json({ limit: "2mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (_req, file, cb) => {
    const ok =
      file.mimetype === "application/pdf" ||
      file.mimetype === "text/plain" ||
      file.originalname.toLowerCase().endsWith(".pdf") ||
      file.originalname.toLowerCase().endsWith(".txt");
    if (!ok) return cb(new Error("Only PDF and TXT files are allowed."));
    cb(null, true);
  },
});

// Simple in-memory document store (sufficient for hackathon/demo).
const documents = new Map(); // id -> { name, text, uploadedAt }

function getGroqClient() {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || apiKey === "your_groq_api_key_here") {
    throw new Error(
      "GROQ_API_KEY is not configured. Add it to server/.env before asking questions.",
    );
  }
  return new Groq({ apiKey });
}

function getGroqModel() {
  return process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
}

async function extractText(file) {
  const name = file.originalname || "document";
  const lower = name.toLowerCase();

  // TXT extraction
  if (file.mimetype === "text/plain" || lower.endsWith(".txt")) {
    const text = file.buffer.toString("utf-8").replace(/\r\n/g, "\n").trim();
    return { name, text };
  }

  // PDF extraction (pdf-parse v2 API)
  const parser = new PDFParse({ data: new Uint8Array(file.buffer) });
  try {
    const result = await parser.getText();
    const text = (result.text || "").replace(/\r\n/g, "\n").trim();
    return { name, text };
  } finally {
    await parser.destroy().catch(() => {});
  }
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "documind-api" });
});

app.post("/api/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded." });
    const { name, text } = await extractText(req.file);
    if (!text) {
      return res.status(400).json({
        error:
          "Could not extract readable text from the file. Try a different PDF/TXT.",
      });
    }
    const id = crypto.randomUUID();
    const doc = {
      id,
      name,
      text,
      uploadedAt: new Date().toISOString(),
      chars: text.length,
    };
    documents.set(id, doc);
    // Return a preview but keep full text server-side for grounding.
    const preview =
      text.length > 4000 ? text.slice(0, 4000) + "\n...[truncated]" : text;
    res.json({ documentId: id, name, chars: text.length, preview });
  } catch (err) {
    console.error("Upload error:", err);
    res.status(500).json({ error: err.message || "Failed to process file." });
  }
});

app.post("/api/ask", async (req, res) => {
  try {
    const { documentId, question, documentText, history, language } =
      req.body || {};
    if (!question || typeof question !== "string" || !question.trim()) {
      return res.status(400).json({ error: "Question is required." });
    }

    let contextText = "";
    let docName = "document";
    if (documentId && documents.has(documentId)) {
      const doc = documents.get(documentId);
      contextText = doc.text;
      docName = doc.name;
    } else if (typeof documentText === "string" && documentText.trim()) {
      // Fallback: client-provided text (still processed through backend only)
      contextText = documentText;
    }

    if (!contextText.trim()) {
      return res.status(400).json({
        error: "No document context found. Please upload a document first.",
      });
    }

    // Cap context size to keep requests reliable.
    const maxChars = 30000;
    const trimmedContext =
      contextText.length > maxChars
        ? contextText.slice(0, maxChars) + "\n\n[Document truncated for length]"
        : contextText;

    const historyMessages = Array.isArray(history)
      ? history
          .filter(
            (m) =>
              m &&
              (m.role === "user" || m.role === "assistant") &&
              typeof m.content === "string",
          )
          .slice(-6)
          .map((m) => ({ role: m.role, content: m.content }))
      : [];

    const languageLine =
      typeof language === "string" && language.trim()
        ? `- Reply in this language when possible: ${language.trim()}.`
        : "";

    const systemInstruction = `You are DocuMind, an AI-powered document assistant.
Rules:
- Answer the user's question using ONLY the information in the provided document.
- If the answer is not present in the document, say so clearly and suggest what to look for.
- Be specific and cite relevant parts of the document (quote short phrases when helpful).
- When asked for summaries, action items, roles/responsibilities, deadlines, or key points, format the answer clearly with headings/bullets.
- Do not invent facts that are not supported by the document.
- give me the response as a plain text dont 
${languageLine}`;

    const documentPrompt = `Document name: ${docName}
---
DOCUMENT CONTENT START
${trimmedContext}
DOCUMENT CONTENT END
---
User question: ${question.trim()}

Answer:`;

    const groq = getGroqClient();
    const completion = await groq.chat.completions.create({
      model: getGroqModel(),
      messages: [
        { role: "system", content: systemInstruction },
        ...historyMessages,
        { role: "user", content: documentPrompt },
      ],
      temperature: 0.2,
    });
    const answer =
      completion.choices?.[0]?.message?.content || "No answer generated.";
    res.json({ answer });
  } catch (err) {
    console.error("Ask error:", err);
    const message = err.message || "Failed to generate answer.";
    const status = message.includes("GROQ_API_KEY")
      ? 400
      : Number.isInteger(err.status)
        ? err.status
        : 500;
    res.status(status).json({ error: message });
  }
});

// Multer/file errors -> clean JSON
app.use((err, _req, res, _next) => {
  if (err) {
    const status =
      err.message && err.message.includes("Only PDF and TXT") ? 400 : 400;
    return res.status(status).json({ error: err.message || "Request error." });
  }
});

app.listen(PORT, () => {
  console.log(`DocuMind API running on http://localhost:${PORT}`);
});
