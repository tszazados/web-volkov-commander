package main

// A Mac lomtára a fájlok régi helyét csak a Findernek jegyzi meg, ezért innen nem lehetne visszahozni őket.

func moveToTrash(string) error { return noTrash{"There is no trash here"} }

func listTrash() []trashed { return nil }
