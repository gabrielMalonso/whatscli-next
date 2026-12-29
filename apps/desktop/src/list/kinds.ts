// What a message carries, in the words of the CLI's terminal interface (`apps/tui/src`).

export type MediaIcon =
  'image' | 'video' | 'audio' | 'file' | 'person' | 'place' | 'poll';

export const mediaKinds: Record<string, [MediaIcon, string]> = {
  imageMessage: ['image', 'Foto'],
  videoMessage: ['video', 'Vídeo'],
  ptvMessage: ['video', 'Recado de vídeo'],
  audioMessage: ['audio', 'Áudio'],
  documentMessage: ['file', 'Documento'],
  stickerMessage: ['image', 'Figurinha'],
  lottieStickerMessage: ['image', 'Figurinha'],
  contactMessage: ['person', 'Contato'],
  contactsArrayMessage: ['person', 'Contatos'],
  locationMessage: ['place', 'Localização'],
  liveLocationMessage: ['place', 'Localização em tempo real'],
  pollCreationMessage: ['poll', 'Enquete'],
  pollCreationMessageV2: ['poll', 'Enquete'],
  pollCreationMessageV3: ['poll', 'Enquete'],
  pollCreationMessageV5: ['poll', 'Enquete'],
  pollCreationMessageV6: ['poll', 'Enquete'],
};
