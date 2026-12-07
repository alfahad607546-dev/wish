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
  customTrackUrl: "./public/assets/audio/background-music.mp3",
});

export const LETTERS_CONTENT = Object.freeze({
  wish: {
    title: "WISH",
    heading: "Happy Birthday, Kayalu!",
    paragraphs: [
      "Kayalu, inniku unakku romba special day. But enakku nee irukkura ovvoru naalume special dhaan.",
      "May your life be filled with endless happiness, beautiful memories and countless reasons to smile.",
      "Un dreams ellame nijam aaganum. Nee eppovume ippadiye happy-ah iru.",
      "Once again, Happy Birthday, my special person! ❤️",
    ],
  },
  you: {
    title: "YOU",
    heading: "There's Something Special About You",
    paragraphs: [
      "Kayalu, unakku un mela evlo special qualities irukku nu unakke theriyama irukkalam.",
      "Your kindness, your cute little smile and your way of talking make you truly special.",
      "Un sirippu paatha automatically enakkum sirippu varum.",
      "Un azhagu un face-la mattum illa, un heart-la irukura kindness-layum irukku.",
      "Never change the beautiful person you are, Kayalu. ❤️",
    ],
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
        title: "Memory 01",
        caption: "",
        mediaType: "image",
        src: "./public/assets/personal-photos/memory-01.jpg",
        futurePath: "./public/assets/personal-photos/memory-01.jpg",
        isPersonalSlot: true,
        side: "left",
        z: 8.8,
      },
      {
        id: "fm-2",
        title: "Memory 02",
        caption: "",
        mediaType: "image",
        src: "./public/assets/personal-photos/memory-02.jpg",
        futurePath: "./public/assets/personal-photos/memory-02.jpg",
        isPersonalSlot: true,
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
        title: "Memory 03",
        caption: "",
        mediaType: "image",
        src: "./public/assets/personal-photos/memory-03.jpg",
        futurePath: "./public/assets/personal-photos/memory-03.jpg",
        isPersonalSlot: true,
        side: "left",
        z: 0.8,
      },
      {
        id: "lm-2",
        title: "Empty Frame",
        caption: "",
        mediaType: "image",
        src: null,
        futurePath: "./public/assets/personal-photos/memory-09.jpg",
        isPersonalSlot: true,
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
        title: "Empty Frame",
        caption: "",
        mediaType: "image",
        src: null,
        futurePath: "./public/assets/personal-photos/memory-10.jpg",
        isPersonalSlot: true,
        side: "left",
        z: -7.2,
      },
      {
        id: "fp-2",
        title: "Memory 04",
        caption: "",
        mediaType: "image",
        src: "./public/assets/personal-photos/memory-04.jpg",
        futurePath: "./public/assets/personal-photos/memory-04.jpg",
        isPersonalSlot: true,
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
        title: "Memory 05",
        caption: "",
        mediaType: "image",
        src: "./public/assets/personal-photos/memory-05.jpg",
        futurePath: "./public/assets/personal-photos/memory-05.jpg",
        isPersonalSlot: true,
        side: "left",
        z: -15.2,
      },
      {
        id: "sd-2",
        title: "Memory 06",
        caption: "",
        mediaType: "image",
        src: "./public/assets/personal-photos/memory-06.jpg",
        futurePath: "./public/assets/personal-photos/memory-06.jpg",
        isPersonalSlot: true,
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
        title: "Memory 07",
        caption: "",
        mediaType: "image",
        src: null,
        futurePath: "./public/assets/personal-photos/memory-07.jpg",
        isPersonalSlot: true,
        side: "left",
        z: -23.2,
      },
      {
        id: "fv-2",
        title: "Memory 08",
        caption: "",
        mediaType: "video",
        src: "./public/assets/personal-photos/memory-08.mp4",
        futurePath: "./public/assets/personal-photos/memory-08.mp4",
        isPersonalSlot: true,
        side: "right",
        z: -26.8,
      },
    ],
  },
];

export const CELEBRATION_CONTENT = Object.freeze({
  proposalMessage:
    "Every memory in this hall leads right here — wishing you the happiest, brightest birthday.",
  heading: "HAPPY BIRTHDAY KAYALU",
  subtitle: "You make our little world beautiful.",
  promiseTitle: "A Little Promise From Me...",
});

