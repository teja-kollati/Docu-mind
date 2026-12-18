import { useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { marked } from "marked";
import DOMPurify from "dompurify";
import "./App.css";

const API_BASE = "http://localhost:5000"

const api = axios.create({
  baseURL: API_BASE,
});

// Configure markdown renderer for safe, readable chat answers.
marked.setOptions({
  gfm: true,
  breaks: true,
});

function renderMarkdown(text) {
  const raw = marked.parse(text || "", { async: false });
  return DOMPurify.sanitize(raw);
}

const SUGGESTIONS = [
  "Summarize this document in 5 bullet points.",
  "What are the key action items and deadlines?",
  "What roles and responsibilities are mentioned?",
  "What are the most important points I should know?",
];

const LANGUAGES = [
  { code: "en-US", label: "English" },
  { code: "hi-IN", label: "Hindi" },
  { code: "es-ES", label: "Spanish" },
  { code: "fr-FR", label: "French" },
  { code: "de-DE", label: "German" },
  { code: "ta-IN", label: "Tamil" },
  { code: "te-IN", label: "Telugu" },
];

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function loadHistory() {
  try {
    const raw = localStorage.getItem("documind_history");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveHistory(items) {
  localStorage.setItem("documind_history", JSON.stringify(items));
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export default function App() {
  const [doc, setDoc] = useState(null); // { id, name, chars, preview }
  const [uploading, setUploading] = useState(false);
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState([]); // {id, role, content, at}
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Ready. Upload a document to begin.");
  const [language, setLanguage] = useState("en-US");
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [incognito, setIncognito] = useState(false);
  const [history, setHistory] = useState(() => loadHistory());
  const [activeHistoryId, setActiveHistoryId] = useState(null);
  const [isListening, setIsListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState({ stt: false, tts: false });
  const [speakingMsgId, setSpeakingMsgId] = useState(null);
  const [isPaused, setIsPaused] = useState(false);

  const fileInputRef = useRef(null);
  const recognitionRef = useRef(null);
  const messagesEndRef = useRef(null);
  const utteranceRef = useRef(null);

  useEffect(() => {
    const stt = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    const tts = !!window.speechSynthesis;
    setSpeechSupported({ stt, tts });
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, asking]);

  // Persist history (excluding incognito sessions)
  useEffect(() => {
    if (!incognito) saveHistory(history);
  }, [history, incognito]);

  const docMeta = useMemo(() => {
    if (!doc) return null;
    const kb = (doc.chars / 1024).toFixed(1);
    return `${doc.name} · ${doc.chars.toLocaleString()} chars (${kb} KB)`;
  }, [doc]);

  function stopSpeaking() {
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setSpeakingMsgId(null);
    setIsPaused(false);
  }

  function speakText(text, msgId) {
    if (!window.speechSynthesis || !text) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = language;
    u.rate = 1;
    u.pitch = 1;
    u.onend = () => {
      setSpeakingMsgId(null);
      setIsPaused(false);
    };
    u.onerror = () => {
      setSpeakingMsgId(null);
      setIsPaused(false);
    };
    utteranceRef.current = u;
    setSpeakingMsgId(msgId);
    setIsPaused(false);
    window.speechSynthesis.speak(u);
  }

  function togglePause() {
    if (!window.speechSynthesis) return;
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      setIsPaused(false);
    } else if (window.speechSynthesis.speaking) {
      window.speechSynthesis.pause();
      setIsPaused(true);
    }
  }

  async function handleUpload(file) {
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".pdf") && !lower.endsWith(".txt")) {
      setError("Please upload a PDF or TXT file.");
      return;
    }
    setError("");
    setUploading(true);
    setStatus(`Uploading "${file.name}"...`);
    stopSpeaking();
    try {
      const form = new FormData();
      form.append("file", file);
      const { data } = await api.post("/api/upload", form);
      setDoc({ id: data.documentId, name: data.name, chars: data.chars, preview: data.preview });
      setMessages([]);
      setActiveHistoryId(null);
      setStatus(`"${data.name}" is ready. Ask a question below.`);
    } catch (e) {
      const message = e.response?.data?.error || e.message || "Upload failed.";
      setError(message);
      setStatus("Upload failed.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function onFileChange(e) {
    const file = e.target.files?.[0];
    handleUpload(file);
  }

  function onDrop(e) {
    e.preventDefault();
    e.currentTarget.classList.remove("dragover");
    const file = e.dataTransfer.files?.[0];
    handleUpload(file);
  }

  function onDragOver(e) {
    e.preventDefault();
    e.currentTarget.classList.add("dragover");
  }
  function onDragLeave(e) {
    e.currentTarget.classList.remove("dragover");
  }

  function persistConversation(nextMessages, docInfo) {
    if (incognito || !docInfo || nextMessages.length === 0) return;
    const title = nextMessages.find((m) => m.role === "user")?.content?.slice(0, 60) || docInfo.name;
    setHistory((prev) => {
      let next;
      if (activeHistoryId) {
        next = prev.map((h) =>
          h.id === activeHistoryId ? { ...h, messages: nextMessages, updatedAt: new Date().toISOString(), doc: docInfo } : h
        );
      } else {
        const entry = {
          id: uid(),
          title,
          doc: { name: docInfo.name, chars: docInfo.chars },
          messages: nextMessages,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        setActiveHistoryId(entry.id);
        next = [entry, ...prev];
      }
      return next.slice(0, 30);
    });
  }

  async function askQuestion(qOverride) {
    const q = (qOverride ?? question).trim();
    if (!q || asking) return;
    if (!doc) {
      setError("Upload a document first so I have something to answer from.");
      return;
    }
    setError("");
    setQuestion("");
    stopSpeaking();

    const userMsg = { id: uid(), role: "user", content: q, at: new Date().toISOString() };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setAsking(true);
    setStatus("Thinking...");

    try {
      // Send only previous turns; the current question is sent separately below.
      const historyPayload = messages.slice(-8).map((m) => ({ role: m.role, content: m.content }));
      const { data } = await api.post("/api/ask", {
        documentId: doc.id,
        question: q,
        history: historyPayload,
        language: LANGUAGES.find((l) => l.code === language)?.label || "English",
      });
      const answer = data.answer || "No answer returned.";
      const assistantMsg = { id: uid(), role: "assistant", content: answer, at: new Date().toISOString() };
      const finalMessages = [...nextMessages, assistantMsg];
      setMessages(finalMessages);
      setStatus("Answer ready.");
      persistConversation(finalMessages, doc);
      if (autoSpeak) speakText(answer, assistantMsg.id);
    } catch (e) {
      const errMsg = e.response?.data?.error || e.message || "Something went wrong.";
      setError(errMsg);
      setStatus("Could not get an answer.");
      const errAssistant = { id: uid(), role: "assistant", content: `Error: ${errMsg}`, at: new Date().toISOString(), isError: true };
      setMessages((prev) => [...prev, errAssistant]);
    } finally {
      setAsking(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    askQuestion();
  }

  function handleKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      askQuestion();
    }
  }

  function toggleListening() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      setError("Speech recognition is not supported in this browser. Try Chrome or Edge.");
      return;
    }
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      return;
    }
    const recognition = new SR();
    recognition.lang = language;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognitionRef.current = recognition;
    setIsListening(true);
    setStatus("Listening... speak your question.");
    setError("");

    let finalTranscript = "";
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalTranscript += t;
        else interim += t;
      }
      setQuestion((finalTranscript + interim).trim());
    };
    recognition.onerror = (event) => {
      if (event.error !== "aborted" && event.error !== "no-speech") {
        setError(`Microphone error: ${event.error}`);
      }
      setIsListening(false);
      setStatus("Ready.");
    };
    recognition.onend = () => {
      setIsListening(false);
      setStatus("Ready.");
      const finalQ = (finalTranscript || question).trim();
      // don't auto-send; let user confirm
      if (finalQ) setQuestion(finalQ);
    };
    recognition.start();
  }

  function loadConversation(entry) {
    setActiveHistoryId(entry.id);
    setMessages(entry.messages || []);
    setStatus(`Loaded conversation: ${entry.title}`);
    setError("");
    // Keep current doc if names match; otherwise warn
    if (!doc || doc.name !== entry.doc?.name) {
      setStatus(`Loaded past conversation for "${entry.doc?.name}". Upload that document again to continue asking new questions.`);
    }
  }

  function deleteConversation(id, e) {
    e.stopPropagation();
    setHistory((prev) => prev.filter((h) => h.id !== id));
    if (activeHistoryId === id) {
      setActiveHistoryId(null);
      setMessages([]);
    }
  }

  function clearChat() {
    stopSpeaking();
    setMessages([]);
    setActiveHistoryId(null);
    setError("");
    setStatus(doc ? `Chat cleared. "${doc.name}" is still loaded.` : "Chat cleared.");
  }

  function newSession() {
    stopSpeaking();
    setDoc(null);
    setMessages([]);
    setQuestion("");
    setError("");
    setActiveHistoryId(null);
    setStatus("Ready. Upload a document to begin.");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
              <path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" stroke="currentColor" strokeWidth="1.6"/>
              <path d="M14 3v4a1 1 0 0 0 1 1h4" stroke="currentColor" strokeWidth="1.6"/>
              <path d="M8 13h8M8 17h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
            </svg>
          </div>
          <div>
            <p className="brand-name">DocuMind</p>
            <p className="brand-tag">AI document assistant</p>
          </div>
        </div>
        <div className="topbar-right">
          <label className="incognito-toggle" title="When on, this conversation won't be saved to history">
            <span className="incognito-label">
              <span className={`incognito-dot ${incognito ? "on" : ""}`} aria-hidden="true"></span>
              Incognito
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={incognito}
              className={`switch ${incognito ? "on" : ""}`}
              onClick={() => setIncognito((v) => !v)}
            >
              <span className="switch-thumb" />
            </button>
          </label>
        </div>
      </header>

      <main className="workspace">
        <aside className="panel panel-left">
          <div className="panel-section">
            <div className="section-head">
              <h2 className="section-title">Document</h2>
              {doc && <button className="btn-ghost small" onClick={newSession}>New</button>}
            </div>

            <div
              className={`upload-zone ${uploading ? "busy" : ""} ${doc ? "has-doc" : ""}`}
              onDrop={onDrop}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onClick={() => !uploading && fileInputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click(); }}
              role="button"
              tabIndex={0}
              aria-label="Upload a PDF or TXT file"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.txt,application/pdf,text/plain"
                onChange={onFileChange}
                hidden
              />
              <div className="upload-icon" aria-hidden="true">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                  <path d="M12 16V4m0 0 4 4m-4-4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
                  <path d="M4 18v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
                </svg>
              </div>
              <p className="upload-primary">
                {uploading ? "Reading document..." : doc ? "Replace document" : "Drop a PDF or TXT here"}
              </p>
              <p className="upload-secondary">
                {uploading ? "Extracting text" : "or click to browse · max 10 MB"}
              </p>
            </div>

            {doc && (
              <div className="doc-card">
                <div className="doc-card-top">
                  <span className="doc-badge">{doc.name.toLowerCase().endsWith(".pdf") ? "PDF" : "TXT"}</span>
                  <span className="doc-name" title={doc.name}>{doc.name}</span>
                </div>
                <p className="doc-meta">{doc.chars.toLocaleString()} characters extracted</p>
                <details className="doc-preview">
                  <summary>Preview extracted text</summary>
                  <pre className="doc-preview-text">{doc.preview}</pre>
                </details>
              </div>
            )}
          </div>

          <div className="panel-section">
            <div className="section-head">
              <h2 className="section-title">Suggestions</h2>
            </div>
            <ul className="suggestions">
              {SUGGESTIONS.map((s) => (
                <li key={s}>
                  <button
                    className="suggestion-btn"
                    onClick={() => { setQuestion(s); }}
                    title="Click to use this prompt"
                  >
                    <span className="suggestion-arrow" aria-hidden="true">↗</span>
                    <span>{s}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="panel-section panel-section-grow">
            <div className="section-head">
              <h2 className="section-title">History</h2>
              {history.length > 0 && (
                <button className="btn-ghost small" onClick={() => { setHistory([]); localStorage.removeItem("documind_history"); }}>Clear</button>
              )}
            </div>
            {history.length === 0 ? (
              <p className="empty-note">Conversations you have (outside incognito) will appear here.</p>
            ) : (
              <ul className="history-list">
                {history.map((h) => (
                  <li key={h.id}>
                    <button
                      className={`history-item ${activeHistoryId === h.id ? "active" : ""}`}
                      onClick={() => loadConversation(h)}
                    >
                      <span className="history-title">{h.title}</span>
                      <span className="history-meta">{h.doc?.name || "Document"}</span>
                    </button>
                    <button className="history-del" aria-label="Delete conversation" onClick={(e) => deleteConversation(h.id, e)} title="Delete">
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        <section className="panel panel-main">
          <div className="chat-head">
            <div>
              <p className="chat-title">Conversation</p>
              <p className="chat-sub">
                {doc ? <span className="chat-doc-name">{docMeta}</span> : "No document loaded yet."}
              </p>
            </div>
            <div className="chat-head-actions">
              <label className="lang-label">
                <span>Answer language</span>
                <select className="lang-select" value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>{l.label}</option>
                  ))}
                </select>
              </label>
              <label className="auto-speak">
                <input type="checkbox" checked={autoSpeak} onChange={(e) => setAutoSpeak(e.target.checked)} />
                <span>Auto-read answers</span>
              </label>
              <button className="btn-ghost small" onClick={clearChat} disabled={messages.length === 0}>Clear chat</button>
            </div>
          </div>

          <div className="messages" aria-live="polite">
            {messages.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon" aria-hidden="true">
                  <svg width="40" height="40" viewBox="0 0 24 24" fill="none">
                    <path d="M8 9h8M8 13h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                    <path d="M12 3a8 8 0 0 0-6.9 12.1L4 21l5.1-1.5A8 8 0 1 0 12 3Z" stroke="currentColor" strokeWidth="1.5"/>
                  </svg>
                </div>
                <h3 className="empty-title">Ask anything about your document</h3>
                <p className="empty-text">
                  Upload a PDF or TXT on the left, then ask for a summary, action items, key points, or any question grounded in the file.
                  You can type or use the microphone.
                </p>
                <div className="empty-chips">
                  {["Summarize", "Action items", "Key points", "Deadlines"].map((t) => (
                    <span className="chip" key={t}>{t}</span>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className={`msg msg-${m.role} ${m.isError ? "msg-error" : ""}`}>
                  <div className="msg-avatar" aria-hidden="true">
                    {m.role === "user" ? "You" : "DM"}
                  </div>
                  <div className="msg-body">
                    <div className="msg-meta">
                      <span className="msg-role">{m.role === "user" ? "You" : "DocuMind"}</span>
                      <span className="msg-time">{formatTime(m.at)}</span>
                    </div>
                    {m.role === "assistant" && !m.isError ? (
                      <div
                        className="msg-content msg-content-markdown"
                        dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) }}
                      />
                    ) : (
                      <div className="msg-content">{m.content}</div>
                    )}
                    {m.role === "assistant" && !m.isError && (
                      <div className="msg-actions">
                        <button
                          className="msg-action-btn"
                          onClick={() => (speakingMsgId === m.id ? stopSpeaking() : speakText(m.content, m.id))}
                          title={speakingMsgId === m.id ? "Stop reading" : "Read aloud"}
                        >
                          {speakingMsgId === m.id ? (
                            <><IconStop /> Stop</>
                          ) : (
                            <><IconSpeaker /> Read aloud</>
                          )}
                        </button>
                        {speakingMsgId === m.id && (
                          <button className="msg-action-btn" onClick={togglePause} title={isPaused ? "Resume" : "Pause"}>
                            {isPaused ? <><IconPlay /> Resume</> : <><IconPause /> Pause</>}
                          </button>
                        )}
                        <button
                          className="msg-action-btn"
                          onClick={() => { navigator.clipboard?.writeText(m.content); }}
                          title="Copy answer"
                        >
                          <IconCopy /> Copy
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
            {asking && (
              <div className="msg msg-assistant">
                <div className="msg-avatar" aria-hidden="true">DM</div>
                <div className="msg-body">
                  <div className="msg-meta">
                    <span className="msg-role">DocuMind</span>
                  </div>
                  <div className="typing" aria-label="Generating answer">
                    <span></span><span></span><span></span>
                  </div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {error && <div className="error-banner" role="alert"><span className="error-dot" aria-hidden="true">!</span>{error}</div>}

          <form className="composer" onSubmit={handleSubmit}>
            <div className="composer-input-wrap">
              <textarea
                className="composer-input"
                placeholder={doc ? "Ask a question about this document..." : "Upload a document first, then ask a question..."}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={handleKeyDown}
                rows={2}
                disabled={asking}
              />
              <div className="composer-tools">
                <button
                  type="button"
                  className={`tool-btn ${isListening ? "listening" : ""}`}
                  onClick={toggleListening}
                  title={speechSupported.stt ? (isListening ? "Stop listening" : "Ask by voice") : "Speech recognition not supported in this browser"}
                  aria-pressed={isListening}
                  disabled={asking}
                >
                  <IconMic />
                  <span className="tool-btn-label">{isListening ? "Listening..." : "Voice"}</span>
                </button>
                <span className="composer-hint">Enter to send · Shift+Enter for new line</span>
              </div>
            </div>
            <button type="submit" className="send-btn" disabled={asking || !question.trim() || !doc}>
              <span>{asking ? "Sending..." : "Send"}</span>
              <IconSend />
            </button>
          </form>

          <p className="status-bar">
            <span className={`status-dot ${asking || uploading ? "busy" : ""}`} aria-hidden="true"></span>
            {status}
            {incognito && <span className="status-incognito"> · Incognito: not saved</span>}
          </p>
        </section>
      </main>

      <footer className="footer">
        <p>DocuMind · Answers are grounded in your uploaded document. Your API key stays on the server.</p>
      </footer>
    </div>
  );
}

function IconMic() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3a2.5 2.5 0 0 0-2.5 2.5v5a2.5 2.5 0 0 0 5 0v-5A2.5 2.5 0 0 0 12 3Z" stroke="currentColor" strokeWidth="1.6"/>
      <path d="M7 10.5a5 5 0 0 0 10 0M12 15.5V20M9 20h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
    </svg>
  );
}
function IconSend() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}
function IconSpeaker() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 9v6h3l4 4V5L7 9H4Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/>
      <path d="M16 9a3 3 0 0 1 0 6M19 6a7 7 0 0 1 0 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
    </svg>
  );
}
function IconStop() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/>
    </svg>
  );
}
function IconPause() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M8 6v12M16 6v12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
    </svg>
  );
}
function IconPlay() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M8 5.5v13l10-6.5L8 5.5Z" fill="currentColor"/>
    </svg>
  );
}
function IconCopy() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="9" width="10" height="10" rx="2" stroke="currentColor" strokeWidth="1.6"/>
      <path d="M7 15H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1" stroke="currentColor" strokeWidth="1.6"/>
    </svg>
  );
}
