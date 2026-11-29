use std::{
    fs::File,
    mem::{offset_of, size_of, size_of_val},
    os::windows::{
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    ptr,
};

use windows_sys::Win32::{
    Foundation::{LocalFree, ERROR_SUCCESS},
    Security::{
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        EqualSid, GetAce, GetTokenInformation, IsValidAcl, IsValidSid, IsWellKnownSid, TokenUser,
        WinBuiltinAdministratorsSid, WinLocalSystemSid, ACCESS_ALLOWED_ACE, ACCESS_DENIED_ACE,
        ACE_HEADER, ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSID,
        SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
    System::{
        SystemServices::{ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE},
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

pub(super) fn is_private_token(file: &File) -> bool {
    file.metadata().is_ok_and(|metadata| {
        metadata.is_file() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
    }) && has_private_acl(file)
}

#[allow(unsafe_code)]
fn has_private_acl(file: &File) -> bool {
    let mut token = ptr::null_mut();
    // GetCurrentProcess supplies a pseudo-handle. A successful open returns an owned handle.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return false;
    }
    // SAFETY: OpenProcessToken succeeded, so this handle must be closed exactly once.
    let token = unsafe { OwnedHandle::from_raw_handle(token) };

    // A TokenUser result contains the header and one SID. Use pointer-aligned storage
    // and retain it until all comparisons against the SID are complete.
    const TOKEN_WORDS: usize =
        (size_of::<TOKEN_USER>() + SECURITY_MAX_SID_SIZE as usize).div_ceil(size_of::<usize>());
    let mut token_user = [0_usize; TOKEN_WORDS];
    let mut bytes_written = 0;
    // SAFETY: The token is live and the aligned buffer is writable for the given size.
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            token_user.as_mut_ptr().cast(),
            size_of_val(&token_user) as u32,
            &mut bytes_written,
        )
    } == 0
    {
        return false;
    }
    // SAFETY: A successful TokenUser query initialized the header and its SID.
    let current_user = unsafe { (*token_user.as_ptr().cast::<TOKEN_USER>()).User.Sid };

    let mut owner = ptr::null_mut();
    let mut dacl = ptr::null_mut();
    let mut descriptor = ptr::null_mut();
    // SAFETY: The file is open and all requested outputs are writable pointer slots.
    if unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            ptr::null_mut(),
            &mut dacl,
            ptr::null_mut(),
            &mut descriptor,
        )
    } != ERROR_SUCCESS
    {
        return false;
    }

    // SAFETY: The reported owner and DACL point inside descriptor, which stays live
    // for all checks. A null DACL allows unrestricted access and is rejected.
    unsafe {
        let is_private = !owner.is_null()
            && EqualSid(owner, current_user) != 0
            && !dacl.is_null()
            && IsValidAcl(dacl) != 0
            && (0..u32::from((*dacl).AceCount))
                .all(|index| has_trusted_sid(dacl, index, current_user));
        LocalFree(descriptor);
        is_private
    }
}

/// The caller must keep the validated ACL and token SID alive for this check.
#[allow(unsafe_code)]
unsafe fn has_trusted_sid(dacl: *const ACL, index: u32, current_user: PSID) -> bool {
    let mut ace = ptr::null_mut();
    // SAFETY: The ACL has been validated, and GetAce returns an entry within it.
    unsafe {
        if GetAce(dacl, index, &mut ace) == 0 || ace.is_null() {
            return false;
        }
        let header = &*ace.cast::<ACE_HEADER>();
        let sid_offset = match u32::from(header.AceType) {
            ACCESS_ALLOWED_ACE_TYPE => offset_of!(ACCESS_ALLOWED_ACE, SidStart),
            ACCESS_DENIED_ACE_TYPE => offset_of!(ACCESS_DENIED_ACE, SidStart),
            _ => return false,
        };

        // A SID has an eight-byte header followed by one DWORD per subauthority.
        // Verify the complete SID fits inside this ACE before passing it to Win32.
        let ace_size = usize::from(header.AceSize);
        if ace_size < sid_offset + 8 {
            return false;
        }
        let sid = ace.cast::<u8>().add(sid_offset);
        let subauthorities = usize::from(*sid.add(1));
        if ace_size < sid_offset + 8 + subauthorities * size_of::<u32>() {
            return false;
        }
        let sid = sid.cast();
        IsValidSid(sid) != 0
            && (EqualSid(sid, current_user) != 0
                || IsWellKnownSid(sid, WinLocalSystemSid) != 0
                || IsWellKnownSid(sid, WinBuiltinAdministratorsSid) != 0)
    }
}
