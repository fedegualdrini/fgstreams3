import type { Channel, ChannelOption } from '@/types/channels';

export const lpfEmbedOption: ChannelOption = {
  name: 'BestLeague Player',
  iframe: 'https://bestleague.day/hls.php?id=1',
};

export const swizardChannels: Channel[] = [
  { name: 'LPF', logo: '', show: true, options: [lpfEmbedOption] },
];
