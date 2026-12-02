/** D-393: a file's name as a row says it, without ".pdf" or ".docx". */
export const bareName = (name: string) => name.replace(/\.(pdf|docx?|xlsx?|csv|txt|rtf|pptx?)$/i, "");

/** D-393: a file's name on a File chip, cut from the front so its end ("REVISED 11-2", "Addendum 2") stays and the toolbar's acts keep their room. */
export const chipName = (name: string, most = 24) => {
  const bare = bareName(name);
  return bare.length <= most ? bare : `…${bare.slice(-(most - 1)).trimStart()}`;
};
