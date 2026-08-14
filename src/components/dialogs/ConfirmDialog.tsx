
import React from 'react';
import { Modal } from './Modal';
import { useI18n } from '../../i18n';

interface ConfirmDialogProps {
    isOpen: boolean;
    title?: string;
    message: string;
    onConfirm: () => void;
    onCancel: () => void;
    confirmText?: string;
    cancelText?: string;
    isDestructive?: boolean;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
    isOpen,
    title,
    message,
    onConfirm,
    onCancel,
    confirmText,
    cancelText,
    isDestructive = false
}) => {
    const { t } = useI18n();
    const resolvedConfirm = confirmText ?? t('confirm');
    const resolvedCancel = cancelText ?? t('cancel');
    return (
        <Modal
            isOpen={isOpen}
            onClose={onCancel}
            title={title}
            width="max-w-sm"
        >
            <div className="space-y-4">
                <p className="text-neutral-300 text-sm leading-relaxed">
                    {message}
                </p>
                <div className="flex justify-end gap-3 mt-6">
                    <button
                        onClick={onCancel}
                        className="px-4 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-sm font-medium transition-colors"
                    >
                        {resolvedCancel}
                    </button>
                    <button
                        onClick={onConfirm}
                        className={`px-4 py-2 rounded-lg text-white text-sm font-medium transition-colors shadow-lg ${isDestructive
                                ? 'bg-red-500/80 hover:bg-red-500 shadow-red-500/20'
                                : 'bg-blue-600 hover:bg-blue-500 shadow-blue-500/20'
                            }`}
                    >
                        {resolvedConfirm}
                    </button>
                </div>
            </div>
        </Modal>
    );
};
