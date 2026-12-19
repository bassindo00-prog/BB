"use client";

import { useState, useRef, useEffect } from "react";
import { 
  MessageCircle, X, Send, Paperclip, Loader2, Bot, 
  Minus, FileSpreadsheet
} from "lucide-react";

interface Message {
  role: "user" | "assistant" | "system";
  content: string;
  fileInfo?: {
    filename: string;
    totalRows: number;
    columns: string[];
  };
}

export function AdminAssistantWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const [inputMsg, setInputMsg] = useState("");
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content: "Halo Admin! Saya **Hermes AI Co-Pilot** siap membantu Anda. Anda bisa meminta saya mengecek antrean rilis, pencarian artis, analisis & rapikan Excel royalti, cek withdraw, atau statistik database."
    }
  ]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, loading, isOpen]);

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if ((!inputMsg.trim() && !selectedFile) || loading) return;

    const userText = inputMsg.trim() || (selectedFile ? `Tolong analisa file ${selectedFile.name}` : "");
    const newMsg: Message = {
      role: "user",
      content: userText,
      ...(selectedFile ? { fileInfo: { filename: selectedFile.name, totalRows: 0, columns: [] } } : {})
    };

    setMessages((prev) => [...prev, newMsg]);
    setInputMsg("");
    setLoading(true);

    try {
      if (selectedFile) {
        const formData = new FormData();
        formData.append("file", selectedFile);
        formData.append("message", userText);

        const res = await fetch("/api/admin/assistant", {
          method: "POST",
          body: formData,
        });

        const data = await res.json();
        setSelectedFile(null);

        if (res.ok && data.reply) {
          setMessages((prev) => [
            ...prev,
            {
              role: "assistant",
              content: data.reply,
              fileInfo: data.fileInfo,
            }
          ]);
        } else {
          setMessages((prev) => [
            ...prev,
            { role: "assistant", content: `⚠️ Gagal memproses file: ${data.error || "Terjadi kesalahan sistem"}` }
          ]);
        }
      } else {
        const res = await fetch("/api/admin/assistant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: userText,
            history: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          }),
        });

        const data = await res.json();
        if (res.ok && data.reply) {
          setMessages((prev) => [...prev, { role: "assistant", content: data.reply }]);
        } else {
          setMessages((prev) => [
            ...prev,
            { role: "assistant", content: `⚠️ Terjadi kesalahan: ${data.error || "Gagal menghubungi AI"}` }
          ]);
        }
      }
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: `⚠️ Gagal mengirim pesan: ${err.message || "Koneksi terputus"}` }
      ]);
    } finally {
      setLoading(false);
    }
  };


  // Helper render konten chat dengan dukungan tombol download dan formatting markdown
  const renderMessageContent = (text: string) => {
    if (!text) return null;

    // Deteksi link markdown [label](url)
    const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
    const parts = [];
    let lastIndex = 0;
    let match;

    while ((match = linkRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(text.substring(lastIndex, match.index));
      }
      const label = match[1];
      const url = match[2];
      const isDownload = url.includes("download") || url.includes("/downloads/") || /\.(xlsx|xls|csv|pdf|json)$/i.test(url);

      parts.push(
        <a
          key={`link-${match.index}`}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          download={isDownload}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 my-1.5 rounded-xl text-xs transition-all cursor-pointer ${
            isDownload
              ? "bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-bold shadow-lg shadow-emerald-500/20 active:scale-95 no-underline border border-emerald-300"
              : "text-emerald-300 underline hover:text-emerald-200"
          }`}
        >
          {isDownload && <span className="text-sm">📥</span>}
          <span>{label}</span>
        </a>
      );
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      parts.push(text.substring(lastIndex));
    }

    return parts.length > 0 ? parts : text;
  };

  return (
    <div className="fixed bottom-5 right-5 sm:bottom-6 sm:right-6 z-[9999]">
      {/* 1. FLOATING CHAT BUTTON (LINGKARAN HIJAU SEPERTI LOGO WHATSAPP) */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label="Buka Chat Hermes AI"
          className="relative w-[52px] h-[52px] sm:w-[56px] sm:h-[56px] rounded-full bg-gradient-to-tr from-[#20ba5c] via-[#25D366] to-[#128C7E] text-white flex items-center justify-center shadow-[0_10px_25px_rgba(37,211,102,0.45)] border border-white/30 hover:scale-108 active:scale-95 transition-all duration-300 cursor-pointer group"
        >
          {/* Subtle Glow */}
          <span className="absolute inset-0 rounded-full bg-white/20 blur-[2px] opacity-0 group-hover:opacity-100 transition-opacity" />
          
          {/* WhatsApp-style Chat Bubble Icon */}
          <MessageCircle className="w-6 h-6 sm:w-7 sm:h-7 text-white transition-transform group-hover:scale-110" />

          {/* Online Indicator Dot */}
          <span className="absolute top-0 right-0 flex h-3 w-3 sm:h-3.5 sm:w-3.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-full w-full bg-emerald-300 border-2 border-[#128C7E]"></span>
          </span>
        </button>
      )}

      {/* 2. CHAT WINDOW (DARK GLASSMORPHISM WITH SUBTLE GREEN ACCENT) */}
      {isOpen && (
        <div className="flex flex-col w-[calc(100vw-2.5rem)] sm:w-[380px] h-[520px] max-h-[82vh] bg-[#120a21]/95 backdrop-blur-2xl border border-white/20 rounded-3xl shadow-[0_20px_60px_rgba(0,0,0,0.65)] overflow-hidden transition-all duration-300 animate-in fade-in zoom-in-95">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/10 bg-gradient-to-r from-emerald-900/60 via-teal-900/40 to-purple-900/40">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#25D366]/30 to-[#128C7E]/40 border border-[#25D366]/50 flex items-center justify-center text-white">
                <Bot className="w-4 h-4 text-emerald-200" />
              </div>
              <div>
                <h3 className="text-xs sm:text-sm font-bold text-white flex items-center gap-1.5">
                  Hermes AI
                  <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/35 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                    Online
                  </span>
                </h3>
                <p className="text-[10px] text-white/50">Admin Co-Pilot Assistant</p>
              </div>
            </div>

            <div className="flex items-center gap-1 text-white/60">
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="p-1.5 hover:text-white hover:bg-white/10 rounded-lg transition cursor-pointer"
                title="Minimize Chat"
              >
                <Minus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="p-1.5 hover:text-white hover:bg-white/10 rounded-lg transition cursor-pointer"
                title="Tutup Chat"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Messages Feed */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap ${
                    m.role === "user"
                      ? "bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-md border border-emerald-400/30 rounded-br-xs"
                      : "bg-white/10 text-white/90 border border-white/15 shadow-sm rounded-bl-xs"
                  }`}
                >
                  {m.fileInfo && (
                    <div className="flex items-center gap-2 p-2 mb-2 rounded-xl bg-white/10 border border-white/15 font-mono text-[11px] text-emerald-200">
                      <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="truncate">{m.fileInfo.filename}</span>
                      {m.fileInfo.totalRows > 0 && (
                        <span className="text-white/60 text-[10px]">({m.fileInfo.totalRows} baris)</span>
                      )}
                    </div>
                  )}
                  {renderMessageContent(m.content)}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex items-center gap-2 text-white/70 text-xs py-2 px-3 rounded-2xl bg-white/10 border border-white/15 w-fit">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                <span className="text-[11px]">Hermes sedang berpikir...</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Selected File Banner */}
          {selectedFile && (
            <div className="px-3.5 py-1.5 bg-emerald-950/70 border-t border-emerald-500/25 flex items-center justify-between text-xs text-emerald-200">
              <div className="flex items-center gap-2 truncate">
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate font-mono text-[11px]">{selectedFile.name}</span>
                <span className="text-[10px] text-white/50">({(selectedFile.size / 1024).toFixed(1)} KB)</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFile(null)}
                className="text-white/60 hover:text-white p-1"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Input Area */}
          <form onSubmit={handleSendMessage} className="p-2.5 border-t border-white/10 bg-black/30">
            <input
              type="file"
              ref={fileInputRef}
              accept=".xlsx,.xls,.csv,.pdf,.txt,.json"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  setSelectedFile(e.target.files[0]);
                }
              }}
            />

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`p-2 rounded-xl border transition cursor-pointer ${
                  selectedFile
                    ? "bg-emerald-500/20 border-emerald-400 text-emerald-300"
                    : "bg-white/10 hover:bg-white/15 border-white/15 text-white/70 hover:text-white"
                }`}
                title="Lampirkan file Excel (.xlsx, .csv)"
              >
                <Paperclip className="w-4 h-4" />
              </button>

              <input
                type="text"
                value={inputMsg}
                onChange={(e) => setInputMsg(e.target.value)}
                placeholder={selectedFile ? "Instruksikan file ini..." : "Tanya Hermes AI..."}
                className="flex-1 bg-white/10 border border-white/20 rounded-xl px-3 py-2 text-xs text-white placeholder-white/40 outline-none focus:border-emerald-400 transition"
              />

              <button
                type="submit"
                disabled={loading || (!inputMsg.trim() && !selectedFile)}
                className="p-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-40 disabled:cursor-not-allowed text-white transition shadow-md cursor-pointer"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
