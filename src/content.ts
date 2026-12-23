// All the words on the site live here. Edit freely — the 3D world, cards and
// classic view are all generated from this file.

export const profile = {
  name: 'Greg Chlosta',
  site: 'https://gregchlosta.tech',
  headline: 'software · AI · fixer of things',
  intro:
    "I love creating and building things: code, AI, and anything that moves. Motorcycles, cars, mountain bikes... I like to fix them and I'm always curious how things work.",
  location: 'Calgary, Alberta',
  phone: '587 832 4640',
  phoneHref: 'tel:+15878324640',
  email: 'grzegorz.chlosta@gmail.com',
  linkedin: 'https://www.linkedin.com/in/greg-chlosta/',
  github: 'https://github.com/gregchlosta',
};

export type IconName = 'mail' | 'phone' | 'linkedin' | 'github';

export interface Link {
  label: string;
  href: string;
  icon: IconName;
}

export const contactLinks: Link[] = [
  { label: profile.email, href: `mailto:${profile.email}`, icon: 'mail' },
  { label: profile.phone, href: profile.phoneHref, icon: 'phone' },
  { label: 'LinkedIn', href: profile.linkedin, icon: 'linkedin' },
  { label: 'GitHub', href: profile.github, icon: 'github' },
];

export type StationKind = 'ai' | 'code' | 'garage' | 'moto' | 'trail' | 'calgary' | 'home' | 'contact';

export interface Station {
  id: StationKind;
  /** Short name floating above the stop in the 3D world. */
  label: string;
  tag: string;
  title: string;
  color: string;
  text: string;
  links?: Link[];
  /** What is wrong here, and the part lying around the valley that puts it right. */
  job: { part: string; broken: string; fixed: string };
}

// Stations are placed clockwise around the trail in this order.
export const stations: Station[] = [
  {
    id: 'ai',
    label: 'AI Lab',
    tag: 'Obsession #1',
    title: 'Playing with AI',
    color: '#a78bfa',
    job: {
      part: 'chip',
      broken: 'The AI is offline. Its chip has gone missing.',
      fixed: 'Back online. It has opinions about your riding.',
    },
    text:
      'AI is the most fun I\'ve had with computers in a long time. I\'m always tinkering with new models and agents, building little tools and experiments just to see what\'s possible.',
  },
  {
    id: 'code',
    label: 'Code Shop',
    tag: 'Day job',
    title: 'I write code',
    color: '#38bdf8',
    job: {
      part: 'bug',
      broken: 'Production is down. There is a bug loose in the meadow, an actual one.',
      fixed: 'Bug caught, build is green. Ship it.',
    },
    text:
      'I\'ve been writing code for years and I still love it. There\'s something really satisfying about starting with an idea and building it into something real that people can use, piece by piece.',
    links: [{ label: 'GitHub', href: profile.github, icon: 'github' }],
  },
  {
    id: 'garage',
    label: 'Garage',
    tag: 'Hands-on',
    title: "If it's broken, I'll fix it",
    color: '#fb923c',
    job: {
      part: 'wheel',
      broken: 'This car is one wheel short of a road trip.',
      fixed: 'Four wheels again. No parts left over, either.',
    },
    text:
      'I do my own car work whenever I can, from regular maintenance to the occasional "how hard can it be?" project. A good set of tools and a free Saturday is pretty much my idea of a great time.',
  },
  {
    id: 'moto',
    label: 'Moto & Cars',
    tag: 'Passion',
    title: 'Motorcycles & cars',
    color: '#f43f5e',
    job: {
      part: 'spark plug',
      broken: 'She won\'t start. The spark plug is missing.',
      fixed: 'First kick. Always a good feeling.',
    },
    text:
      'Two wheels or four, I love anything that moves. Nothing clears my head like a ride on an open Alberta road, and I\'m just as into how these machines work as how they feel to drive.',
  },
  {
    id: 'trail',
    label: 'Trailhead',
    tag: 'Outdoors',
    title: 'Mountain biking',
    color: '#4ade80',
    job: {
      part: 'planks',
      broken: 'The jump lost its planks, so the trail is closed.',
      fixed: 'Jump rebuilt. There is a new one in the meadow, too.',
    },
    text:
      'Living this close to the Rockies means amazing trails are never far away. I climb for the view, come down for the grin, and of course I wrench on my own bikes too.',
  },
  {
    id: 'calgary',
    label: 'Calgary',
    tag: 'Home base',
    title: 'Calgary, Alberta',
    color: '#facc15',
    job: {
      part: 'fuse',
      broken: 'Blown fuse. All of downtown is dark.',
      fixed: 'Lights on, from here to the horizon.',
    },
    text:
      'Calgary is home, with big prairie sky on one side and the mountains on the other. Always happy to grab a coffee and chat about tech, bikes or whatever you\'re building.',
  },
  {
    id: 'home',
    label: 'Home Projects',
    tag: 'Builder',
    title: 'Projects around the house',
    color: '#2dd4bf',
    job: {
      part: 'hammer',
      broken: 'The roof leaks and the hammer walked off.',
      fixed: 'Roof patched, fire lit. I am the guy.',
    },
    text:
      'Renovations, repairs, upgrades... if something around the house needs doing, I don\'t call a guy. I am the guy.',
  },
  {
    id: 'contact',
    label: 'Say hello',
    tag: 'Contact',
    title: 'Say hi',
    color: '#f472b6',
    job: {
      part: 'letter',
      broken: 'The mailbox is empty. A letter blew away.',
      fixed: 'You\'ve got mail. Your turn to write one.',
    },
    text:
      'Got an idea, a project, or just want to chat about AI, code or bikes? Drop me a line, I\'d love to hear from you.',
    links: contactLinks,
  },
];

export interface Project {
  title: string;
  /** One line: what it is and the problem it solved. */
  text: string;
  href?: string;
}

/** Shown on the closing card once everything is fixed. The section stays hidden while this is empty. */
export const projects: Project[] = [];

export const ending = {
  tag: 'All fixed',
  title: 'You are the guy.',
  text:
    "Eight broken things, one motorbike, and you put every one of them back together. If you've got something that needs building or fixing, I'd love to hear about it.",
};
