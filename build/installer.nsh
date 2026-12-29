; User data is never removed by the uninstaller. This message informs the user about its location. Separately updated
; engines, downloaded installers and the description of the hardware contain no user data and are removed, but not when an
; update of the application runs the uninstaller.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\${PRODUCT_NAME}\engines"
    RMDir /r "$LOCALAPPDATA\${PRODUCT_NAME}\updates"
    RMDir /r "$LOCALAPPDATA\${PRODUCT_NAME}\profiles"
    RMDir "$LOCALAPPDATA\${PRODUCT_NAME}"
  ${endif}
  ${ifNot} ${isUpdated}
  ${andIfNot} ${Silent}
    ${if} $LANGUAGE == 2052
      MessageBox MB_OK|MB_ICONINFORMATION "程序已移除。录音、字幕、术语表、声音样本和离线模型仍保留在你的数据文件夹里（默认名为 LecturiendData）。$\r$\n$\r$\n如果不再需要，可以自己删除这个文件夹，以及 $APPDATA\Lecturiend。" /SD IDOK
    ${else}
      MessageBox MB_OK|MB_ICONINFORMATION "The program has been removed. Your recordings, transcripts, glossaries, voice samples and offline models are still in your data folder (named LecturiendData unless you changed it).$\r$\n$\r$\nIf you no longer need them, delete that folder and $APPDATA\Lecturiend yourself." /SD IDOK
    ${endif}
  ${endif}
!macroend
