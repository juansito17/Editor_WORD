"use client";
import React, { useRef, useState } from 'react';
import { FileText, Download, CheckCircle, Loader2, Upload } from 'lucide-react';
import { motion } from 'framer-motion';

export default function Home() {
  const [content, setContent] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [result, setResult] = useState<{ text: string; references?: any[]; docxUrl?: string } | null>(null);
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

    try {
      const response = await fetch('/api/format-apa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: content }),
      });

      if (!response.ok) throw new Error('Error processing document');

      const data = await response.json();
      setResult({ text: data.formattedText || data.text, references: data.references });
    } catch (error) {
      console.error(error);
      alert('Hubo un error al procesar el documento.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownloadDocx = async () => {
    if (!result?.text) return;

    try {
      const response = await fetch('/api/generate-docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: result.text, references: result.references }),
      });

      if (!response.ok) throw new Error('Error generating DOCX');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Documento_APA7.docx';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (error) {
      console.error(error);
      alert('Error al generar el archivo DOCX.');
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 font-sans selection:bg-blue-200">
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <FileText className="text-blue-600 w-6 h-6" />
            <h1 className="text-xl font-semibold tracking-tight">APA 7 Canvas</h1>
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
              <span>Aplicar Normas APA 7</span>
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
              placeholder="Pega aquí el texto de tu documento, empiez a escribir, o sube tu documento Word..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>
        </section>

        {/* Preview (Output) */}
        <section className="flex flex-col h-[calc(100vh-8rem)]">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-neutral-500 uppercase tracking-wider">Vista Previa APA 7</h2>
            {result && (
              <button
                onClick={handleDownloadDocx}
                className="text-sm flex items-center space-x-1 text-blue-600 hover:text-blue-700 font-medium transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Descargar DOCX</span>
              </button>
            )}
          </div>
          <div className="flex-1 bg-white border border-neutral-200 rounded-xl shadow-sm overflow-hidden relative">
            {isProcessing ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 backdrop-blur-sm z-10">
                <Loader2 className="w-8 h-8 text-blue-600 animate-spin mb-4" />
                <p className="text-neutral-600 font-medium">Procesando el documento...</p>
                <p className="text-sm text-neutral-400 mt-2">Aplicando reglas APA 7th Edition</p>
              </div>
            ) : null}

            <div className="w-full h-full p-6 overflow-y-auto bg-[#fdfdfd] text-neutral-800 leading-[2em] font-serif">
              {result ? (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="whitespace-pre-wrap max-w-[800px] mx-auto text-[12pt]"
                >
                  {result.text}
                </motion.div>
              ) : (
                <div className="h-full flex items-center justify-center text-neutral-400">
                  <p>El resultado formateado aparecerá aquí.</p>
                </div>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
