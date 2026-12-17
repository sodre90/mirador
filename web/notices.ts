import type { Dispatch } from "react";
import type { AppAction } from "./state.ts";

let show: Dispatch<AppAction> | null = null;

/** Lets anything on the page show a notice at the top of the window, through the app's state. */
export const noticesThrough = (dispatch: Dispatch<AppAction>) => {
  show = dispatch;
};

export const showNotice = (text: string) => {
  show?.({ type: "notice", text });
};
