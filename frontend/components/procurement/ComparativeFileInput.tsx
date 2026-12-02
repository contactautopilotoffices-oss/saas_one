'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Eye, FileText, X } from 'lucide-react';

interface ComparativeFileInputProps {
    file: File | null;
    onChange: (file: File | null) => void;
    disabled?: boolean;
}

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * File picker for material request approval attachments with a selected-file
 * preview card (filename, size, image thumbnail, and new-tab preview link).
 */
export default function ComparativeFileInput({ file, onChange, disabled }: ComparativeFileInputProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);

    useEffect(() => {
        if (!file) {
            setPreviewUrl(null);
            if (inputRef.current) inputRef.current.value = '';
            return;
        }
        const url = URL.createObjectURL(file);
        setPreviewUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [file]);

    const isImage = Boolean(file && (file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name)));
    const isPdf = Boolean(file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)));
    const isInlinePreviewable = isImage || isPdf;

    return (
        <div>
            <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">
                Upload File / Image (Optional)
            </label>
            <div className="flex items-center gap-2">
                <input
                    ref={inputRef}
                    type="file"
                    disabled={disabled}
                    accept="application/pdf,image/*,.xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                    onChange={(e) => onChange(e.target.files?.[0] || null)}
                    className="w-full text-xs text-slate-600 file:mr-4 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-[10px] file:font-black file:uppercase file:bg-primary/10 file:text-primary hover:file:bg-primary/20 disabled:opacity-50"
                />
                {file && (
                    <button
                        type="button"
                        disabled={disabled}
                        onClick={() => onChange(null)}
                        className="text-[10px] font-bold text-rose-500 hover:text-rose-700 hover:bg-rose-50 px-2.5 py-1.5 rounded-lg border border-rose-200 shrink-0 transition-colors disabled:opacity-50"
                    >
                        Clear
                    </button>
                )}
            </div>

            {file && previewUrl && (
                <div className="mt-2 flex items-center gap-3 p-2.5 rounded-lg bg-white border border-slate-200 shadow-sm">
                    {isImage ? (
                        <a
                            href={previewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Click to preview image"
                            className="w-10 h-10 rounded-md overflow-hidden border border-slate-200 shrink-0 bg-slate-100 block"
                        >
                            <img src={previewUrl} alt={file.name} className="w-full h-full object-cover" />
                        </a>
                    ) : (
                        <div className="w-10 h-10 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0">
                            <FileText className="w-5 h-5" />
                        </div>
                    )}

                    <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-slate-800 break-all leading-snug">
                            {file.name}
                        </p>
                        <p className="text-[10px] font-medium text-slate-500 mt-0.5">
                            {formatFileSize(file.size)}
                        </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        <a
                            href={previewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            download={isInlinePreviewable ? undefined : file.name}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 text-[10px] font-black uppercase tracking-wider transition-colors"
                        >
                            <Eye className="w-3.5 h-3.5" />
                            {isInlinePreviewable ? 'Preview' : 'Open'}
                        </a>
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={() => onChange(null)}
                            aria-label="Remove selected file"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors disabled:opacity-50"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
