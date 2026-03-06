"use client";
import React, { useRef, useState } from 'react';
import { FileText, Download, CheckCircle, Loader2, Upload } from 'lucide-react';
import { motion } from 'framer-motion';

export default function Home() {
  const [content, setContent] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressStatus, setProgressStatus] = useState('');
  const [result, setResult] = useState<{ blocks: any[]; docxUrl?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
    const baseClasses = "mb-4 text-[12pt] font-serif";
    switch (block.type) {
      case 'TitlePage':
        const m = block.metadata || {};
        return (
          <div key={index} className="flex flex-col items-center justify-center my-12 mb-24 border-b border-neutral-200 pb-12">
            <h1 className="text-[14pt] font-bold text-center mb-8">{m.title || "Sin Título"}</h1>
            <p className="text-[12pt] text-center mb-1">{m.author || "Autor Desconocido"}</p>
            <p className="text-[12pt] text-center mb-1">{m.affiliation || "Institución"}</p>
            <p className="text-[12pt] text-center mb-1">{m.course || "Curso"}</p>
            <p className="text-[12pt] text-center mb-1">{m.instructor || "Instructor"}</p>
            <p className="text-[12pt] text-center">{m.date || "Fecha"}</p>
            <div className="w-full text-center mt-12 text-sm text-neutral-400 italic">-- Salto de Página --</div>
          </div>
        );
      case 'Title':
      case 'Heading1':
        return <h1 key={index} className={`${baseClasses} text-center font-bold`}>{block.text}</h1>;
      case 'Heading2':
        return <h2 key={index} className={`${baseClasses} font-bold`}>{block.text}</h2>;
      case 'Heading3':
        return <h3 key={index} className={`${baseClasses} font-bold italic`}>{block.text}</h3>;
      case 'Heading4':
        return <h4 key={index} className={`${baseClasses} font-bold indent-8`}>{block.text}</h4>;
      case 'Heading5':
        return <h5 key={index} className={`${baseClasses} font-bold italic indent-8`}>{block.text}</h5>;
      case 'BlockQuote':
        return <blockquote key={index} className={`${baseClasses} pl-8`}>{block.text}</blockquote>;
      case 'Reference':
        return <p key={index} className={`${baseClasses} pl-8 -indent-8`}>{block.text}</p>;
      case 'Paragraph':
      default:
        return <p key={index} className={`${baseClasses} indent-8`}>{block.text}</p>;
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
              <span>Auto-Estructurar APA 7</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-8 grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Editor (Input) */}
        <section className="flex flex-col h-[calc(100vh-8rem)]">
          <h2 className="text-sm font-medium text-neutral-500 mb-3 uppercase tracking-wider">Tu Texto Original</h2>
          <div className="flex-1 bg-white border border-neutral-200 rounded-xl shadow-sm overflow-hidden focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-transparent transition-all">
            <textarea
              className="w-full h-full p-6 resize-none focus:outline-none text-neutral-700 leading-relaxed"
              placeholder="Pega aquí el texto de tu documento o sube tu documento Word..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>
        </section>

        {/* Preview (Output) */}
        <section className="flex flex-col h-[calc(100vh-8rem)]">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-neutral-500 uppercase tracking-wider">Vista Estructural APA 7</h2>
            {result && (
              <button
                onClick={handleDownloadDocx}
                className="text-sm flex items-center space-x-1 text-blue-600 hover:text-blue-700 font-medium transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Descargar DOCX Estricto</span>
              </button>
            )}
          </div>
          <div className="flex-1 bg-white border border-neutral-200 rounded-xl shadow-sm overflow-hidden relative">
            {isProcessing ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 backdrop-blur-sm z-10 p-8">
                <Loader2 className="w-8 h-8 text-blue-600 animate-spin mb-4" />
                <p className="text-neutral-700 font-semibold text-center mb-1">Procesando con Agentes IA...</p>
                {progressStatus && (
                  <motion.p
                    key={progressStatus}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="text-sm text-blue-600 text-center mt-2 font-mono bg-blue-50 px-3 py-1 rounded-full"
                  >
                    ⚙ {progressStatus}
                  </motion.p>
                )}
              </div>
            ) : null}

            <div className="w-full h-full p-6 overflow-y-auto bg-[#fdfdfd] text-neutral-800 leading-[2em] font-serif">
              {result && result.blocks ? (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="max-w-[800px] mx-auto"
                >
                  {result.blocks.map((block, i) => renderBlock(block, i))}
                </motion.div>
              ) : (
                <div className="h-full flex items-center justify-center text-neutral-400">
                  <p>Al procesar, los bloques clasificados aparecerán aquí.</p>
                </div>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
