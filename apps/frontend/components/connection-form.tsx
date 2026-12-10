'use client';

/**
 * Formulario para conectar una propiedad de Tag Manager.
 */
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { CheckCircle2, Eye, EyeOff, ExternalLink, Pencil, XCircle } from 'lucide-react';
import { useAvailableModels, useSaveModelConfig } from '../hooks/use-model-config';
import { cn } from '../lib/utils';
import { PROVIDER_KEY_PLACEHOLDER, PROVIDER_KEY_URL, PROVIDER_LABEL, PROVIDERS } from '../lib/ai-provider';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import type { ModelOption } from '../lib/types';

/** Popup de resultado de "Test" de la API key — éxito/error, calcado del mockup UI-ajustes.html (#status-modal). */
function ConnectionStatusDialog({
  status,
  onOpenChange,
}: {
  status: { type: 'success' | 'error'; title: string; message: string } | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={status !== null} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="max-w-sm text-center">
        {status && (
          <div className="flex flex-col items-center">
            <div
              className={cn(
                'mb-3 flex h-14 w-14 items-center justify-center rounded-full',
                status.type === 'success' ? 'bg-success/15 text-success' : 'bg-destructive/15 text-destructive'
              )}
            >
              {status.type === 'success' ? <CheckCircle2 className="h-7 w-7" /> : <XCircle className="h-7 w-7" />}
            </div>
            <DialogTitle className="mb-1.5">{status.title}</DialogTitle>
            <p className="text-sm text-muted-foreground">{status.message}</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// Mismo shape que saveModelConfigBodySchema en src/ai/model-config-routes.ts.
const connectionFormSchema = z.object({
  provider: z.enum(['claude', 'gemini', 'openai', 'deepseek', 'openrouter']),
  apiKey: z.string().min(1, 'Ingresa una API key.'),
  selectedModel: z.string().min(1, 'Elige un modelo de la lista.'),
});

type ConnectionFormValues = z.infer<typeof connectionFormSchema>;

export function ConnectionForm({ onSaved }: { onSaved: () => void }) {
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);
  const [locked, setLocked] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [status, setStatus] = useState<{ type: 'success' | 'error'; title: string; message: string } | null>(null);
  const fetchModels = useAvailableModels();
  const saveConfig = useSaveModelConfig();

  const form = useForm<ConnectionFormValues>({
    resolver: zodResolver(connectionFormSchema),
    defaultValues: { provider: 'claude', apiKey: '', selectedModel: '' },
  });

  async function handleTest() {
    const valid = await form.trigger(['provider', 'apiKey']);
    if (!valid) return;

    const { provider, apiKey } = form.getValues();
    fetchModels.mutate(
      { provider, apiKey },
      {
        onSuccess: (options) => {
          setModelOptions(options);
          const preferred = options.find((option) => option.recommended) ?? options[0];
          form.setValue('selectedModel', preferred?.id ?? '');
          if (options.length === 0) {
            setStatus({
              type: 'error',
              title: 'Sin modelos disponibles',
              message: 'La API key es válida, pero ese proveedor no devolvió ningún modelo disponible para ella.',
            });
            return;
          }
          setLocked(true);
          setStatus({
            type: 'success',
            title: 'API key válida',
            message: `La API key de ${PROVIDER_LABEL[provider]} es válida. Elige un modelo y guarda la conexión.`,
          });
        },
        onError: (error) =>
          setStatus({
            type: 'error',
            title: 'Error de conexión',
            message:
              error instanceof Error
                ? error.message
                : 'La API key ingresada no es válida o está incompleta. Revísala e inténtalo nuevamente.',
          }),
      }
    );
  }

  function handleUnlock() {
    setLocked(false);
    setModelOptions([]);
    form.setValue('selectedModel', '');
  }

  function handleSave(values: ConnectionFormValues) {
    saveConfig.mutate(values, {
      onSuccess: () => {
        toast.success('Modelo conectado');
        onSaved();
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : 'No se pudo guardar la conexión.'),
    });
  }

  return (
    <form onSubmit={form.handleSubmit(handleSave)} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Label htmlFor="connection-provider">Proveedor</Label>
        <Controller
          control={form.control}
          name="provider"
          render={({ field }) => (
            // Con la API key ya probada el proveedor queda fijo: cambiarlo guardaba
            // la clave y el modelo de un proveedor bajo otro. «Editar API key» lo libera.
            <Select value={field.value} onValueChange={field.onChange} disabled={locked}>
              <SelectTrigger id="connection-provider" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDERS.map((provider) => (
                  <SelectItem key={provider} value={provider}>
                    {PROVIDER_LABEL[provider]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <Label htmlFor="connection-api-key">API key</Label>
          <a
            href={PROVIDER_KEY_URL[form.watch('provider')]}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground transition hover:text-primary"
          >
            Conseguir API key
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
        <div className="flex w-full items-center gap-2">
          <div className="relative flex-1">
            <Input
              id="connection-api-key"
              type={showApiKey ? 'text' : 'password'}
              autoComplete="off"
              readOnly={locked}
              placeholder={PROVIDER_KEY_PLACEHOLDER[form.watch('provider')]}
              className={cn('pr-9', locked && 'cursor-not-allowed bg-muted text-muted-foreground')}
              {...form.register('apiKey')}
            />
            <button
              type="button"
              onClick={() => setShowApiKey((v) => !v)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground transition hover:text-foreground"
              aria-label={showApiKey ? 'Ocultar API key' : 'Mostrar API key'}
            >
              {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {locked ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={handleUnlock}
              aria-label="Editar API key"
              className="shrink-0"
            >
              <Pencil className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={handleTest}
              disabled={fetchModels.isPending}
              className="shrink-0"
            >
              Probar
            </Button>
          )}
        </div>
        {form.formState.errors.apiKey && (
          <p className="text-xs text-muted-foreground">{form.formState.errors.apiKey.message}</p>
        )}
      </div>

      {modelOptions.length > 0 && (
        <div className="flex flex-col gap-1">
          <Label htmlFor="connection-model">Modelo</Label>
          <Controller
            control={form.control}
            name="selectedModel"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="connection-model" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {modelOptions.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.displayName}
                      {option.recommended ? ' (recomendado)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
        </div>
      )}

      {modelOptions.length > 0 && (
        <Button type="submit" disabled={saveConfig.isPending} className="w-full">
          Guardar conexión
        </Button>
      )}

      <ConnectionStatusDialog status={status} onOpenChange={(open) => !open && setStatus(null)} />
    </form>
  );
}
