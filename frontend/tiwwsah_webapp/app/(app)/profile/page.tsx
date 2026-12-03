"use client";

// AI-assisted changes (written with Codex), cited per the CSC398 AI policy.

import { UserRound } from "lucide-react";
import {useState, useEffect} from "react";
import {apiFetch} from "../../../lib/api-fetch";
import {apiFromData} from "../../../lib/api-fromdata";
import VoiceRecorder from "./voiceTraining";

export default function ProfilePage() {
    const [username, setUserName] = useState("");
    const [verified, isVerified] = useState(false);
    const [firstName, setFirstName] = useState("");
    const [lastName, setLastName] = useState("");
    const[loaded, isLoaded] = useState(false);
    const[editing, isEditing] = useState(false);
    const[clicked, Clicked] = useState(false);
    const[profile, setProfile] = useState({ username: "", firstName:"", lastName:"" });
    const empty = "Loading...";

    useEffect(() => {
        async function loadUser() {
            try{
                const response = await apiFetch(`${process.env.NEXT_PUBLIC_API_URL}/api/v1/users/me`,"GET")
                if (!response.ok) {
                    throw new Error("Unable to load profile");
                }
                const data = await response.json()
                setUserName(data.username);
                // TODO: ASK WHICH VERIFICATION FROM THE API IS USE
                isVerified(data.verified);
                setFirstName(data.first_name);
                setLastName(data.last_name);
                setProfile({username: data.username, firstName: data.first_name, lastName: data.last_name});
                isLoaded(true);
            }
            catch(ex){
                console.error(ex);
            }
        }
        void loadUser();
    }, []);

    function checkStatus() {
        if (verified) {return (<span>Verified</span>);}
        else {return(<span>Unverified</span>);}
    }

    function setNewInfo(){
        setProfile({username: username, firstName: firstName, lastName: lastName});
        isEditing(false);
    }

    function revertChanges(){
        setUserName(profile.username);
        setFirstName(profile.firstName);
        setLastName(profile.lastName);
    }

    function updateProfile() {
        return (
            <div className="info_container">
                <div className="profile">
                    <div className="profile_icon"><UserRound aria-hidden="true"/></div>
                    <button className="update_button" onClick={() => setNewInfo()}> Save Edits </button>
                </div>
                <div className="profile_info">
                    <b>Username:</b>
                    <br/>
                    <div className="profile_text">{
                        <input
                            value={username}
                            onChange={(e) =>
                                setUserName( e.target.value )
                            }
                        />}
                    </div>
                    <b>First Name:</b>
                    <br/>
                    <div className="profile_text">{
                        <input
                        value={firstName}
                        onChange={(e) =>
                            setFirstName(e.target.value)
                        }
                    />}</div>
                    <b>Last Name:</b>
                    <br/>
                    <div className="profile_text">{
                        <input
                            value={lastName}
                            onChange={(e) =>
                                setLastName( e.target.value)
                            }
                        />
                    }</div>
                    <b>Verification Status:</b>
                    <br/>
                    <div className="profile_text">{checkStatus()}</div>
                </div>
            </div>);
    }

    function mainPage(){
        if (!editing){ return (information()); }
        else { return (updateProfile()); }
    }

    function voiceTraining(){
        if (!clicked) {return (
            <div>
                <button className="vt_button" onClick={() => Clicked(true)}>
                    Voice Training
                </button>
            </div>
        ); }
        else {
            return (
                <section>
                <div className="voice_training_section">
                    <VoiceRecorder/>
                    <br/>
                    <br/>
                </div>
                <br/>
                <button className="vt_button" onClick={() => Clicked(false)}>
                    Exit Voice Training
                </button>
                </section>
            );
        }
    }

    function information(){
        if (!loaded) {
            return (
                <section>
                <div className="info_container">
                    <div className="profile">
                        <div className="profile_icon"><UserRound aria-hidden="true"/></div>
                        <button className="update_button" onClick={() => isEditing(true)}> Edit Profile </button>
                    </div>
                    <div className="profile_info">
                        <b>Username:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                        <br/>
                        <b>First Name:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                        <br/>
                        <b>Last Name:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                        <br/>
                        <b>Verification Status:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                    </div>
                </div>
                <div>{voiceTraining()}</div>
                </section>
            );
        }

        else {
            return (
                <section>
                <div className="info_container">
                    <div className="profile">
                        <div className="profile_icon"><UserRound aria-hidden="true"/></div>
                        <button className="update_button" onClick={() => isEditing(true)}> Edit Profile </button>
                    </div>
                    <div className="profile_info">
                        <b>Username:</b>
                        <br/>
                        <div className="profile_text">{username}</div>
                        <b>First Name:</b>
                        <br/>
                        <div className="profile_text">{firstName}</div>
                        <b>Last Name:</b>
                        <br/>
                        <div className="profile_text">{lastName}</div>
                        <b>Verification Status:</b>
                        <br/>
                        <div className="profile_text">{checkStatus()}</div>
                    </div>
                </div>
                <div>{voiceTraining()}</div>
                </section>
            );
        }
    }

  return (
      <section className="page">
          <header className="page-header">
              <div>
                  <h1>Profile</h1>
                  <p>Control how you&apos;re identified by others and review your verification status</p>
              </div>
          </header>
        <div className="profile_card">
            {mainPage()}
        </div>
      </section>

  );
}

