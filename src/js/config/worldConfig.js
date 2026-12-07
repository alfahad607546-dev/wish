/**
 * Centralized configuration for Stage 02: OUR LITTLE WORLD.
 * Edit personalized messages, photograph paths, and 3D model paths here.
 */

export const MODEL_ASSETS = Object.freeze({
  boy: "./public/assets/models/boy.glb",
  girl: "./public/assets/models/girl.glb",
  giftBox: "./public/assets/models/gift-box.glb",
});

export const AUDIO_CONFIG = Object.freeze({
  // Optional: set to "./public/assets/audio/theme.mp3" to play a custom track instead of the gentle music-box synth.
  customTrackUrl: null,
});

export const LETTERS_CONTENT = Object.freeze({
  wish: {
    title: "WISH",
    heading: "Happy Birthday, My Special Person!",
    storageKey: "our-little-world-wish-message",
    defaultMessage:
      "May this year bring you calm mornings, bright laughter, and every quiet dream your heart holds. You deserve a world as warm and wonderful as you are.",
  },
  you: {
    title: "YOU",
    heading: "Everything You Are",
    storageKey: "our-little-world-you-message",
    defaultMessage:
      "Your kindness softens every room, your smile turns ordinary minutes into treasures, and your gentle spirit brings so much happiness into my life every single day.",
  },
  ourWorld: {
    title: "OUR WORLD",
    promptText: "Ready to enter our little world?",
    buttonText: "ENTER OUR WORLD →",
  },
});

export const MEMORY_ZONES = [
  {
    id: "first-memories",
    title: "OUR FIRST MEMORIES",
    zCenter: 7,
    photos: [
      {
        id: "fm-1",
        title: "The Very First Hello",
        caption: "Where our story quietly began — replace with your favorite early photo.",
        src: "./public/assets/photos/first-memories/photo-01.png",
        side: "left",
        z: 8.8,
      },
      {
        id: "fm-2",
        title: "First Walk Together",
        caption: "Still smiling when thinking about how easy everything felt from day one.",
        src: "./public/assets/photos/first-memories/photo-02.png",
        side: "right",
        z: 5.2,
      },
    ],
  },
  {
    id: "little-moments",
    title: "LITTLE MOMENTS",
    zCenter: -1,
    photos: [
      {
        id: "lm-1",
        title: "Warm Coffee & Laughter",
        caption: "Tiny everyday moments that somehow mean the absolute world.",
        src: "./public/assets/photos/little-moments/photo-01.png",
        side: "left",
        z: 0.8,
      },
      {
        id: "lm-2",
        title: "Golden Hour Glow",
        caption: "Peaceful evenings and conversations that never seem to end.",
        src: "./public/assets/photos/little-moments/photo-02.png",
        side: "right",
        z: -2.8,
      },
    ],
  },
  {
    id: "favourite-photos",
    title: "FAVOURITE PHOTOS",
    zCenter: -9,
    photos: [
      {
        id: "fp-1",
        title: "My Favorite Smile",
        caption: "A frame that always brings instant warmth whenever I look at it.",
        src: "./public/assets/photos/favourite-photos/photo-01.png",
        side: "left",
        z: -7.2,
      },
      {
        id: "fp-2",
        title: "Pure Joy",
        caption: "Candid happiness captured in a single timeless frame.",
        src: "./public/assets/photos/favourite-photos/photo-02.png",
        side: "right",
        z: -10.8,
      },
    ],
  },
  {
    id: "special-days",
    title: "SPECIAL DAYS",
    zCenter: -17,
    photos: [
      {
        id: "sd-1",
        title: "A Day To Remember",
        caption: "Milestones and celebrations that stay close to the heart.",
        src: "./public/assets/photos/special-days/photo-01.png",
        side: "left",
        z: -15.2,
      },
      {
        id: "sd-2",
        title: "Under Bright Skies",
        caption: "Adventures made sweeter simply because we shared them together.",
        src: "./public/assets/photos/special-days/photo-02.png",
        side: "right",
        z: -18.8,
      },
    ],
  },
  {
    id: "forever-memories",
    title: "FOREVER MEMORIES",
    zCenter: -25,
    photos: [
      {
        id: "fv-1",
        title: "Always & Forever",
        caption: "Looking ahead to all the memories still waiting for us.",
        src: "./public/assets/photos/forever-memories/photo-01.png",
        side: "left",
        z: -23.2,
      },
      {
        id: "fv-2",
        title: "Our Little Sanctuary",
        caption: "No matter where life takes us, this little world is always ours.",
        src: "./public/assets/photos/forever-memories/photo-02.png",
        side: "right",
        z: -26.8,
      },
    ],
  },
];

export const CELEBRATION_CONTENT = Object.freeze({
  proposalMessage:
    "Every memory in this hall leads right here — wishing you the happiest, brightest birthday.",
  heading: "HAPPY BIRTHDAY ❤️",
  subtitle: "You make our little world beautiful.",
  storageKey: "our-little-world-final-message",
  defaultFinalMessage:
    "Thank you for being the most gentle, radiant part of every single day. Here is to another year of laughter, peace, and memories made together.",
});

