// ../workbench-core/src/layout.ts
var LAYOUT_PRESET_LIST = [
  { id: "single", label: "\u5355\u683C", count: 1, columns: "1fr" },
  { id: "dual", label: "\u53CC\u683C", count: 2, columns: "repeat(2, 1fr)" },
  { id: "triple", label: "\u4E09\u683C", count: 3, columns: "repeat(3, 1fr)" },
  { id: "quad", label: "\u56DB\u683C", count: 4, columns: "repeat(2, 1fr)", rows: "repeat(2, minmax(0, 1fr))" },
  { id: "hexa", label: "\u516D\u683C", count: 6, columns: "repeat(3, 1fr)", rows: "repeat(2, minmax(0, 1fr))" }
];
var TASK_LAYOUT_CHOICES = [
  { id: "dual", layout: "dual", count: 2, label: "\u53CC\u683C" },
  { id: "triple", layout: "triple", count: 3, label: "\u4E09\u683C" },
  { id: "quad", layout: "quad", count: 4, label: "\u56DB\u683C" },
  { id: "five", layout: "hexa", count: 5, label: "\u4E94\u7A97" },
  { id: "hexa", layout: "hexa", count: 6, label: "\u516D\u683C" }
];

export {
  LAYOUT_PRESET_LIST,
  TASK_LAYOUT_CHOICES
};
