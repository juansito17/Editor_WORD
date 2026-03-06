"use client";
import React, { useRef, useState } from 'react';
import { FileText, Download, CheckCircle, Loader2, Upload, MessageSquare, Send, X, User, Bot } from 'lucide-react';
import { motion } from 'framer-motion';

// ── Paginación estilo Word ────────────────────────────────────────────────────
// Altura útil por hoja carta a 96 dpi: 1056px - 2×96px (márgenes 1in) = 864px
const PAGE_CONTENT_HEIGHT = 864;

function estimateBlockHeight(block: any): number {
  // 12pt a 96dpi = 16px; interlineado doble = 32px por línea
  const lineH = 32;
  // Área de contenido: 816px - 2×96px márgenes = 624px ÷ ~8px por carácter (TNR 12pt)
  const cpl = 78;
  switch (block.type) {
    case 'TitlePage': return PAGE_CONTENT_HEIGHT; // ocupa la hoja completa → siguiente bloque en página nueva
    case 'Title':
    case 'Heading1': return lineH;
    case 'Heading2': return lineH;
    case 'Abstract':
    case 'Heading4':
    case 'Heading5': {
      // Heading4/5 contienen el texto del párrafo inline — calcular como párrafo normal
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return lines * lineH;
    }
    case 'ListItem': {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / (cpl - 4)));
      return lines * lineH;
    }
    default: {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return lines * lineH;
    }
  }
}

function paginateBlocks(blocks: any[]): any[][] {
  const pages: any[][] = [[]];
  let currentH = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const h = estimateBlockHeight(block);
    const isHeading = ['Title','Heading1','Heading2','Heading3','Heading4','Heading5'].includes(block.type);
    // Protección viuda/huérfano: si es un encabezado, reservar espacio para él + 1 párrafo siguiente
    const nextH = isHeading && blocks[i + 1] ? estimateBlockHeight(blocks[i + 1]) : 0;
    const needed = h + nextH;
    if (currentH + needed > PAGE_CONTENT_HEIGHT && pages[pages.length - 1].length > 0) {
      pages.push([]);
      currentH = 0;
    }
    pages[pages.length - 1].push(block);
    currentH += h;
  }
  return pages;
}
// ─────────────────────────────────────────────────────────────────────────────

export default function Home() {
  const [content, setContent] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressStatus, setProgressStatus] = useState('');
  const [result, setResult] = useState<{ blocks: any[]; docxUrl?: string } | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(true);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [chatMessage, setChatMessage] = useState('');
  const [chatThread, setChatThread] = useState<{ role: 'user' | 'assistant', content: string }[]>([]);
  const [isChatting, setIsChatting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.type !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      alert("Por favor sube un archivo Word (.docx)");
      return;
    }

    setIsProcessing(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const response = await fetch('/api/parse-document', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) throw new Error('Failed to parse docx');

      const data = await response.json();
      setContent(data.text);
      setResult(null); // Clear previous results
    } catch (error) {
      console.error(error);
      alert('Error al leer el archivo Word.');
    } finally {
      setIsProcessing(false);
      if (fileInputRef.current) fileInputRef.current.value = ''; // Reset input
    }
  };

  const handleApplyAPA = async () => {
    if (!content.trim()) return;
    setIsProcessing(true);
    setResult(null);
    setProgressStatus('Iniciando agentes...');

    try {
      const response = await fetch('/api/format-apa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: content }),
      });

      if (!response.ok || !response.body) throw new Error('Error processing document');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const payload = JSON.parse(line.slice(6));
            if (payload.error) {
              alert('Error del agente: ' + payload.error);
            } else if (payload.status) {
              setProgressStatus(payload.status);
            }
            if (payload.blocks) {
              setResult({ blocks: payload.blocks });
              setIsEditorOpen(false); // Auto-close editor on first result to show canvas
            }
          } catch (e) {
            // Ignore malformed lines
          }
        }
      }
    } catch (error) {
      console.error(error);
      alert('Hubo un error al procesar el documento.');
    } finally {
      setIsProcessing(false);
      setProgressStatus('');
    }
  };

  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatMessage.trim() || !result?.blocks || isChatting) return;

    const userMsg = chatMessage;
    setChatThread(prev => [...prev, { role: 'user', content: userMsg }]);
    setChatMessage('');
    setIsChatting(true);

    try {
      const response = await fetch('/api/chat-edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocks: result.blocks, message: userMsg }),
      });

      if (!response.ok) throw new Error('Failed to chat-edit');

      const data = await response.json();
      if (data.blocks) {
        setResult({ blocks: data.blocks });
      }
      setChatThread(prev => [...prev, { role: 'assistant', content: data.explanation || 'Documento actualizado según tus instrucciones.' }]);
      setTimeout(scrollToBottom, 100);
    } catch (error) {
      console.error(error);
      setChatThread(prev => [...prev, { role: 'assistant', content: 'Lo siento, hubo un error al procesar tu solicitud.' }]);
    } finally {
      setIsChatting(false);
    }
  };

  const handleDownloadDocx = async () => {
    if (!result?.blocks) return;

    try {
      const response = await fetch('/api/generate-docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocks: result.blocks }),
      });

      if (!response.ok) throw new Error('Error generating DOCX');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Documento_APA7_Estructurado.docx';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (error) {
      console.error(error);
      alert('Error al generar el archivo DOCX.');
    }
  };

  const renderBlock = (block: any, index: number) => {
    // APA 7: Times New Roman 12pt, doble espacio, sin espacio extra entre párrafos
    const base: React.CSSProperties = {
      fontFamily: "'Times New Roman', 'Times', serif",
      fontSize: '12pt',
      lineHeight: '2',
      margin: 0,
      padding: 0,
      color: '#000',
    };

    switch (block.type) {
      case 'TitlePage': {
        const m = block.metadata || {};
        // APA 7: título empieza ~3-4 líneas dobles desde el margen superior
        return (
          <div key={index} style={{ ...base, paddingTop: 'calc(3 * 2 * 12pt)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0 }}>
            <p style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>{m.title || 'Sin Título'}</p>
            <p style={{ ...base, textAlign: 'center' }}>&nbsp;</p>
            <p style={{ ...base, textAlign: 'center' }}>{m.author || ''}</p>
            <p style={{ ...base, textAlign: 'center' }}>{m.affiliation || ''}</p>
            <p style={{ ...base, textAlign: 'center' }}>{m.course || ''}</p>
            <p style={{ ...base, textAlign: 'center' }}>{m.instructor || ''}</p>
            <p style={{ ...base, textAlign: 'center' }}>{m.date || ''}</p>
          </div>
        );
      }
      case 'Title':
      case 'Heading1':
        return <p key={index} style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>{block.text}</p>;
      case 'Heading2':
        return <p key={index} style={{ ...base, fontWeight: 'bold', textAlign: 'left' }}>{block.text}</p>;
      case 'Heading3':
        return <p key={index} style={{ ...base, fontWeight: 'bold', fontStyle: 'italic', textAlign: 'left' }}>{block.text}</p>;
    case 'Heading4': {
      // APA 7: inline con el párrafo — "Nombre del Título. Texto continúa..."
      const dot4 = block.text?.indexOf('. ');
      if (dot4 > -1) {
        return (
          <p key={index} style={{ ...base, textIndent: '0.5in' }}>
            <span style={{ fontWeight: 'bold' }}>{block.text.slice(0, dot4 + 1)}</span>
            {block.text.slice(dot4 + 1)}
          </p>
        );
      }
      return <p key={index} style={{ ...base, fontWeight: 'bold', textIndent: '0.5in' }}>{block.text}</p>;
    }
    case 'Heading5': {
      // APA 7: inline, bold+italic, con sangría
      const dot5 = block.text?.indexOf('. ');
      if (dot5 > -1) {
        return (
          <p key={index} style={{ ...base, textIndent: '0.5in' }}>
            <span style={{ fontWeight: 'bold', fontStyle: 'italic' }}>{block.text.slice(0, dot5 + 1)}</span>
            {block.text.slice(dot5 + 1)}
          </p>
        );
      }
      return <p key={index} style={{ ...base, fontWeight: 'bold', fontStyle: 'italic', textIndent: '0.5in' }}>{block.text}</p>;
    }
    case 'Abstract':
      // APA 7: título "Abstract" centrado+negrita, párrafo SIN sangría de primera línea
      return (
        <div key={index}>
          <p style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>Abstract</p>
          <p style={{ ...base }}>{block.text}</p>
        </div>
      );
      case 'BlockQuote':
        return <p key={index} style={{ ...base, paddingLeft: '0.5in' }}>{block.text}</p>;
      case 'Reference':
        return <p key={index} style={{ ...base, paddingLeft: '0.5in', textIndent: '-0.5in' }}>{block.text}</p>;
      case 'ListItem':
        return (
          <div key={index} style={{ ...base, display: 'flex', paddingLeft: '0.5in' }}>
            <span style={{ marginRight: '0.3em', flexShrink: 0 }}>&bull;</span>
            <span>{block.text.replace(/^[•\-]\s*/, '')}</span>
          </div>
        );
      case 'Paragraph':
      default: {
        // Fallback: bullets inline (• A • B • C)
        const inlineBullets = block.text?.split(/\s*•\s*/).filter((s: string) => s.trim());
        if (inlineBullets && inlineBullets.length > 1) {
          return (
            <div key={index}>
              {inlineBullets.map((item: string, i: number) => (
                <div key={i} style={{ ...base, display: 'flex', paddingLeft: '0.5in' }}>
                  <span style={{ marginRight: '0.3em', flexShrink: 0 }}>&bull;</span>
                  <span>{item}</span>
                </div>
              ))}
            </div>
          );
        }
        return <p key={index} style={{ ...base, textIndent: '0.5in' }}>{block.text}</p>;
      }
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 font-sans selection:bg-blue-200">
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <FileText className="text-blue-600 w-6 h-6" />
            <h1 className="text-xl font-semibold tracking-tight">APA 7 Canvas <span className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded-full ml-2">Agents</span></h1>
          </div>
          <div className="flex items-center space-x-4">
            <a
              href="/APASeventhEdition.xsl"
              download
              className="text-sm text-neutral-500 hover:text-neutral-900 transition-colors"
            >
              Descargar Archivo .xsl
            </a>

            <input
              type="file"
              accept=".docx"
              className="hidden"
              ref={fileInputRef}
              onChange={handleFileUpload}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing}
              className="bg-neutral-100 hover:bg-neutral-200 text-neutral-700 px-4 py-2 rounded-lg font-medium transition-all flex items-center space-x-2 border border-neutral-300"
              title="Subir documento Word (.docx)"
            >
              <Upload className="w-4 h-4" />
              <span>Subir Archivo</span>
            </button>

            <button
              onClick={handleApplyAPA}
              disabled={isProcessing || !content.trim()}
              className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white px-4 py-2 rounded-lg font-medium shadow-sm transition-all flex items-center space-x-2"
            >
              {isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
              <span>Auto-Estructurar</span>
            </button>

            <div className="h-8 w-px bg-neutral-200 mx-2" />

            <button
              onClick={() => setIsEditorOpen(!isEditorOpen)}
              className={`p-2 rounded-lg border transition-all ${isEditorOpen ? 'bg-blue-50 border-blue-200 text-blue-600' : 'bg-white border-neutral-300 text-neutral-700 hover:bg-neutral-50'}`}
              title="Alternar Editor de Texto"
            >
              <FileText className="w-5 h-5" />
            </button>

            <button
              onClick={() => setIsChatOpen(!isChatOpen)}
              className={`p-2 rounded-lg border transition-all ${isChatOpen ? 'bg-blue-50 border-blue-200 text-blue-600' : 'bg-white border-neutral-300 text-neutral-700 hover:bg-neutral-50'}`}
              title="Abrir Chat con IA"
            >
              <MessageSquare className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex h-[calc(100vh-4rem)] overflow-hidden bg-neutral-100">
        {/* Left Sidebar: Original Text Editor */}
        {isEditorOpen && (
          <aside className="w-80 border-r border-neutral-200 bg-white flex flex-col animate-in slide-in-from-left duration-300">
            <div className="p-4 border-b border-neutral-200 bg-neutral-50 flex items-center justify-between">
              <h2 className="text-xs font-bold text-neutral-500 uppercase tracking-widest">Texto Original</h2>
              <button onClick={() => setIsEditorOpen(false)} className="text-neutral-400 hover:text-neutral-600 lg:hidden">
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              className="flex-1 p-4 resize-none focus:outline-none text-neutral-700 leading-relaxed text-sm bg-neutral-50/30"
              placeholder="Pega aquí el texto..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </aside>
        )}

        {/* Main Content: The Canvas */}
        <section className="flex-1 overflow-y-auto flex flex-col items-center bg-neutral-200 py-8 px-4">

          {/* Barra superior con título y botón de exportar */}
          <div className="w-full max-w-[816px] flex items-center justify-between mb-6">
            <h2 className="text-xs font-semibold text-neutral-300 uppercase tracking-widest">Vista Estructural APA 7</h2>
            {result && (
              <button
                onClick={handleDownloadDocx}
                className="text-sm flex items-center space-x-2 bg-blue-600 text-white px-4 py-2 rounded-full hover:bg-blue-700 font-semibold transition-all shadow-sm"
              >
                <Download className="w-4 h-4" />
                <span>Exportar a Word</span>
              </button>
            )}
          </div>

          {/* Overlay de carga flotante */}
          {isProcessing && (
            <div
              className="fixed top-16 left-0 right-0 bottom-0 z-50 flex items-center justify-center"
              style={{ backgroundColor: 'rgba(40,40,40,0.6)', backdropFilter: 'blur(3px)' }}
            >
              <div className="bg-white p-8 rounded-2xl shadow-2xl border border-neutral-100 flex flex-col items-center">
                <Loader2 className="w-12 h-12 text-blue-600 animate-spin mb-6" />
                <p className="text-neutral-700 font-bold text-lg text-center mb-2">IA en Movimiento</p>
                {progressStatus && (
                  <motion.div
                    key={progressStatus}
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="text-xs text-blue-600 text-center font-mono bg-blue-50 border border-blue-100 px-4 py-2 rounded-full flex items-center space-x-2"
                  >
                    <span className="w-2 h-2 bg-blue-400 rounded-full animate-pulse" />
                    <span>{progressStatus}</span>
                  </motion.div>
                )}
              </div>
            </div>
          )}

          {/* Hojas de documento (multi-página estilo Word) */}
          {result?.blocks ? (
            paginateBlocks(result.blocks).map((pageBlocks, pageIndex) => (
              <div
                key={pageIndex}
                className="w-full max-w-[816px] min-h-[1056px] bg-white shadow-[0_4px_24px_rgba(0,0,0,0.45)] border border-neutral-300 relative mb-8 animate-in fade-in duration-500"
                style={{ padding: '1in' }}
              >
                {/* Número de página: top-right — APA 7: portada no lleva número visible */}
                {pageIndex > 0 && (
                  <div style={{
                    position: 'absolute',
                    top: '0.4in',
                    right: '1in',
                    fontFamily: "'Times New Roman', serif",
                    fontSize: '12pt',
                    lineHeight: '1',
                    color: '#000',
                  }}>
                    {pageIndex + 1}
                  </div>
                )}

                <div className="w-full text-neutral-800">
                  <div className="space-y-0">
                    {pageBlocks.map((block, i) => renderBlock(block, i))}
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div
              className="w-full max-w-[816px] min-h-[1056px] bg-white shadow-[0_4px_24px_rgba(0,0,0,0.45)] border border-neutral-300 relative mb-8"
              style={{ padding: '1in' }}
            >
              <div className="flex flex-col items-center justify-center text-neutral-300 border-2 border-dashed border-neutral-100 rounded-xl py-64">
                <FileText className="w-16 h-16 mb-4 opacity-20" />
                <p className="text-lg font-medium">El lienzo está listo</p>
                <p className="text-sm opacity-60 mt-1">Sube contenido para iniciar la magia APA</p>
              </div>
            </div>
          )}
        </section>

        {/* Right Sidebar: Assistant Chat */}
        {isChatOpen && (
          <aside className="w-96 border-l border-neutral-200 bg-white flex flex-col animate-in slide-in-from-right duration-300 shadow-xl z-20">
            <div className="p-4 border-b border-neutral-200 bg-neutral-50 flex items-center justify-between">
              <h3 className="font-bold text-neutral-700 flex items-center space-x-2 text-sm uppercase tracking-wider">
                <MessageSquare className="w-4 h-4 text-blue-600" />
                <span>Asistente de Edición</span>
              </h3>
              <button onClick={() => setIsChatOpen(false)} className="text-neutral-400 hover:text-neutral-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-neutral-50/30">
              {chatThread.length === 0 && (
                <div className="text-center py-12 px-6">
                  <div className="bg-blue-50 w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-4">
                    <Bot className="w-6 h-6 text-blue-600" />
                  </div>
                  <h4 className="font-bold text-neutral-800 mb-2">¡Hola!</h4>
                  <p className="text-xs text-neutral-500 leading-relaxed">
                    Soy tu copiloto APA. Pídeme que resuma párrafos, corrija citas o ajuste el tono de cualquier sección.
                  </p>
                </div>
              )}
              {chatThread.map((msg, i) => (
                <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[90%] p-3 rounded-2xl text-sm shadow-sm ${msg.role === 'user'
                    ? 'bg-blue-600 text-white rounded-br-none'
                    : 'bg-white border border-neutral-200 text-neutral-800 rounded-bl-none'
                    }`}>
                    <div className="flex items-center space-x-2 mb-1 opacity-70">
                      {msg.role === 'user' ? <User className="w-3 h-3" /> : <Bot className="w-3 h-3" />}
                      <span className="text-[9px] uppercase font-bold tracking-widest">
                        {msg.role === 'user' ? 'Tú' : 'IA'}
                      </span>
                    </div>
                    <p className="leading-relaxed">{msg.content}</p>
                  </div>
                </div>
              ))}
              {isChatting && (
                <div className="flex justify-start">
                  <div className="bg-white border border-neutral-200 p-3 rounded-2xl rounded-bl-none flex items-center space-x-3 shadow-sm">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                    <span className="text-xs text-neutral-400 font-medium">Refactorizando documento...</span>
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <form onSubmit={handleChatSubmit} className="p-4 border-t border-neutral-200 bg-white">
              <div className="relative">
                <input
                  type="text"
                  value={chatMessage}
                  onChange={(e) => setChatMessage(e.target.value)}
                  placeholder="Instrucciones para la IA..."
                  className="w-full pl-4 pr-12 py-3 bg-neutral-100 border-none rounded-xl text-sm focus:ring-2 focus:ring-blue-500 transition-all font-medium"
                />
                <button
                  type="submit"
                  disabled={!chatMessage.trim() || isChatting}
                  className="absolute right-2 top-2 p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-all disabled:opacity-30"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </form>
          </aside>
        )}
      </main>
    </div>
  );
}
