"use strict";

const stinyTouchKeys=["left","right","up","down","slide","switch","anchor","climb","use","dropHose","wand","throw"];

function sanitizeStinyTouchPreferences(value){
  const layout={};
  for(const key of stinyTouchKeys){
    const original=value?.layout?.[key];
    if(!original||typeof original!=="object")continue;
    const entry={};
    if(Number.isFinite(original.x)&&Number.isFinite(original.y)){
      entry.x=Math.max(0,Math.min(1,original.x));
      entry.y=Math.max(0,Math.min(1,original.y));
    }
    if(Number.isFinite(original.size))entry.size=Math.max(40,Math.min(90,original.size));
    layout[key]=entry;
  }
  return {layout,availableOnly:value?.availableOnly===true};
}

const stinyDefaultTouchPreferences={
  "layout": {
    "left": {
      "x": 0.039819,
      "y": 0.849904,
      "size": 76
    },
    "right": {
      "x": 0.155172,
      "y": 0.850746,
      "size": 76
    },
    "up": {
      "x": 0.846713,
      "y": 0.694846,
      "size": 74
    },
    "use": {
      "x": 0.927943,
      "y": 0.61847,
      "size": 63
    },
    "down": {
      "x": 0.769121,
      "y": 0.778594
    },
    "wand": {
      "x": 0.936961,
      "y": 0.470072
    },
    "climb": {
      "x": 0.703446,
      "y": 0.728014
    },
    "slide": {
      "x": 0.828645,
      "y": 0.882229,
      "size": 61
    },
    "throw": {
      "x": 0.827009,
      "y": 0.432007
    },
    "anchor": {
      "x": 0.799473,
      "y": 0.545592
    },
    "switch": {
      "x": 0.872563,
      "y": 0.5348
    },
    "dropHose": {
      "x": 0.759673,
      "y": 0.65086
    }
  },
  "availableOnly": false
};
