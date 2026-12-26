/**
 * @fileOverview A Text-to-Speech (TTS) AI agent using the official OpenAI SDK.
 *
 * - convertTextToSpeech - A function that converts text into playable audio.
 * - TextToSpeechInput - The input type for the convertTextToSpeech function.
 * - TextToSpeechOutput - The return type for the convertTextToSpeech function.
 */
import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { synthesizeTtsAudio } from '@/lib/server/tts';

export const TextToSpeechInputSchema = z.object({
  text: z.string().describe('The text to convert to speech.'),
  gender: z
    .enum(['male', 'female'])
    .optional()
    .describe('The preferred gender of the voice. Defaults to female.'),
});
export type TextToSpeechInput = z.infer<typeof TextToSpeechInputSchema>;

export const TextToSpeechOutputSchema = z.object({
  audioDataUri: z.string().describe('The generated audio as a WAV Data URI.'),
});
export type TextToSpeechOutput = z.infer<typeof TextToSpeechOutputSchema>;

// Satu suara perempuan konsisten semua toko (26 Des 2026):
// gpt-4o-mini-tts voice coral speed 0,95 lewat server TTS bersama
// (cache privat TTL 10 menit). Gender lama diabaikan.
export const textToSpeechFlow = ai.defineFlow(
  {
    name: 'textToSpeechFlow',
    inputSchema: TextToSpeechInputSchema,
    outputSchema: TextToSpeechOutputSchema,
  },
  async ({ text, gender }) => {
    void gender;
    const { audioDataUri } = await synthesizeTtsAudio(text);
    return { audioDataUri };
  }
);

export async function convertTextToSpeech(
  input: TextToSpeechInput
): Promise<TextToSpeechOutput> {
    return textToSpeechFlow(input);
}
