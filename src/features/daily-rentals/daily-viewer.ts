"use client";

import { createContext } from "react";

// For local recovery keys only. The server independently checks the current user.
export const DailyViewer = createContext<string | undefined>(undefined);
